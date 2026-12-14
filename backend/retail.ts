import { readCatalogueRevision } from './catalogue-revision';
import { timingSafeEqual } from 'node:crypto';
import { db, error, isAppDatabaseError, json, type RouterContext, type RouterResponse } from '@appdeploy/sdk';
import { accountKey, branchNames, isBranch, type Branch } from './management-auth';
import { quoteDelivery, zonesFor } from './checkout.js';
import { openMobileMoney, paymentOptions, signedPaymentReference, verifiedMobileMoney } from './retail-payments';
import type { Order, Product, Stock } from './management';

export type BranchSettings = { id: Branch; pickup: boolean; delivery: boolean; open: boolean; hours: string; version: number; zones?: [string, number | null][] | null };
export const settingsTable = 'pharmacy_branch_settings';
export const paymentTable = 'pharmacy_payment_references';
export const trackingLifetime = 30 * 24 * 60 * 60 * 1000;
const branches = Object.keys(branchNames) as Branch[];
export const orderIndex = 'pharmacy_online_order_index';
const origins = new Set(['https://dek450pharm.com', 'https://www.dek450pharm.com']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const tokenFormat = /^[a-f0-9]{64}$/;
const contactPattern = /^\+?[0-9][0-9 ()-]{7,23}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function orderTable(branch: Branch) {
  return 'pharmacy_' + branch + '_orders';
}

export async function branchSettings() {
  const settings = await db.get<BranchSettings>(settingsTable, branches, { consistent: true });
  return branches.map((id, index) => settings[index] ?? { id, pickup: true, delivery: true, open: true, hours: '08:00–22:00 GMT', version: 0 });
}

export function publicZones(availability: Record<string, unknown>, settings: BranchSettings) {
  if (!settings.open || !settings.delivery) return [];
  if (Array.isArray(settings.zones)) return settings.zones;
  const parent = object(availability._delivery);
  const raw = object(parent[settings.id]);
  return zonesFor(settings.id, {
    enabled: settings.open && settings.delivery && (settings.version > 0 || raw.enabled !== false),
    areas: Array.isArray(raw.areas) ? raw.areas.filter(name => typeof name === 'string') : [],
    feePesewas: Number.isSafeInteger(raw.feePesewas) && Number(raw.feePesewas) >= 0 ? Number(raw.feePesewas) : null,
  }) as [string, number | null][];
}

export function paymentReceipt(method: string, reference: string, order: Order) {
  return db.tx.add(paymentTable, [{
    id: accountKey(method + ':' + reference.toUpperCase()), reference, method, orderId: order.id, branch: order.branch,
    total: order.total, at: new Date().toISOString(),
  }]);
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, max: number) {
  return typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
}
function validId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}
function authorizedTracking(order: Order, token: unknown) {
  return typeof token === 'string' && tokenFormat.test(token) && !!order.trackingHash &&
    Date.parse(order.createdAt) + trackingLifetime > Date.now() &&
    timingSafeEqual(Buffer.from(accountKey(token), 'hex'), Buffer.from(order.trackingHash, 'hex'));
}

type Sources = {
  snapshot: () => Promise<{ availability: Record<string, unknown> }>;
  publicCatalogue: () => Promise<{
    items: { id: string; name: string; brand: string; category: string; pack: string; online: boolean }[];
    branches: { id: Branch; open: boolean; pickup: boolean; delivery: boolean; hours: string; zones: [string, number | null][]; stock: Record<string, { price: number | null; quantity: number | null }> }[];
    hidden: string[];
  }>;
  product: (id: string) => Promise<Product | null>;
  stock: (branch: Branch, ids: string[]) => Promise<Stock[]>;
  writeOrder: (order: Order, fields: Record<string, unknown>) => ReturnType<typeof db.tx.update> | ReturnType<typeof db.tx.add>;
  throttle: (key: string, limit: number) => Promise<boolean>;
};

export function retailRoutes(source: Sources) {
  async function find(id: string) {
    const [indexed] = await db.get<{ branch: Branch }>(orderIndex, [id], { consistent: true });
    if (indexed) {
      const [order] = await db.get<Order>(orderTable(indexed.branch), [id], { consistent: true });
      if (order?.phase === 'transferred') return findAfterTransfer(id, indexed.branch);
      return order;
    }
    return findAfterTransfer(id);
  }

  async function findAfterTransfer(id: string, excluded?: Branch) {
    const candidates = await Promise.all(branches.filter(branch => branch !== excluded).map(async branch => (await db.get<Order>(orderTable(branch), [id], { consistent: true }))[0]));
    return candidates.find(order => !!order && order.phase !== 'transferred') ?? null;
  }

  async function reconcile(order: Order) {
    if (order.paidAt || order.paymentChoice !== 'mobile-money' || !order.paymentStarted) return;
    if (!(await verifiedMobileMoney(order.id, order.total))) return;
    const at = new Date().toISOString();
    const paymentReference = 'dek450-' + order.id;
    try {
      await db.transact([
        source.writeOrder(order, { paidAt: at, payment: 'Mobile money', paymentReference, updatedAt: at,
          history: [...order.history, { at, by: 'Paystack', action: order.phase === 'cancelled'
            ? 'Payment received after cancellation · review required' : 'Mobile money verified' }].slice(-40) }),
        paymentReceipt('provider', paymentReference, order),
      ]);
    } catch (failure) {
      if ((await find(order.id))?.paidAt) return;
      throw failure;
    }
  }

  async function status(order: Order) {
    const takingPayment = ['confirmed', 'preparing', 'ready'].includes(order.phase) && !order.paidAt;
    const wallet = order.paymentChoice === 'direct-transfer' && takingPayment
      ? order.transferDestination ?? (await paymentOptions()).wallet : null;
    return {
      id: order.id, branch: order.branch, lines: order.lines.map(({ name, quantity, price }) => ({ name, quantity, price })),
      customer: order.customer, contact: order.contact, address: order.delivery ? order.address : undefined,
      zone: order.delivery ? order.zone : undefined, billingAddress: order.billingAddress,
      payment: order.paidAt ? order.payment : undefined,
      total: order.total, fee: order.fee, delivery: order.delivery, phase: order.phase, paid: Boolean(order.paidAt),
      refunded: order.refundAmount || 0, paymentChoice: order.paymentChoice, paymentPending: Boolean(order.transferReference),
      canPay: takingPayment && order.paymentChoice === 'mobile-money',
      wallet, shortCode: order.id.slice(0, 8).toUpperCase(),
    };
  }

  const viaStore = (action: (ctx: RouterContext) => Promise<RouterResponse>, limit?: number) => async (ctx: RouterContext) => {
    const origin = ctx.event?.headers?.origin ?? ctx.event?.headers?.Origin;
    const headers: Record<string, string> = {
      'Cache-Control': 'no-store, private', 'X-Robots-Tag': 'noindex, nofollow', Vary: 'Origin',
    };
    if (typeof origin === 'string' && origins.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
    if (origin && !headers['Access-Control-Allow-Origin']) return error('Origin is unavailable.', 403);
    try {
      const ip = ctx.event?.requestContext?.http?.sourceIp ?? ctx.event?.requestContext?.identity?.sourceIp;
      const response = limit && ip && !(await source.throttle('retail_' + limit + '_' + accountKey(String(ip)), limit))
        ? error('Too many requests. Please try again shortly.', 429) : await action(ctx);
      return { ...response, headers: { ...response.headers, ...headers } };
    } catch (failure) {
      const conflict = isAppDatabaseError(failure) && ['AppDatabaseConflict', 'AppDatabaseDuplicateId', 'AppDatabaseConditionFailed'].includes(failure.code);
      const response = conflict ? error('This record changed. Refresh and try again.', 409) : error('The shop service could not confirm this request. Please retry.', 503);
      return { ...response, headers: { ...response.headers, ...headers } };
    }
  };

  const preflight = viaStore(async () => ({
    statusCode: 204, body: '', headers: {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
    },
  }));

  return {
    'OPTIONS /api/retail/catalogue': [preflight],
    'OPTIONS /api/retail/order': [preflight],
    'OPTIONS /api/retail/track': [preflight],
    'GET /api/retail/catalogue': [viaStore(async ctx => {
      const [{ revision }, payments] = await Promise.all([readCatalogueRevision(), paymentOptions()]);
      const methods = { mobileMoney: payments.paystack, directTransfer: Boolean(payments.wallet) };
      // Refresh expiring product photo URLs periodically even when the catalogue stays unchanged.
      const marker = [revision, Number(methods.mobileMoney), Number(methods.directTransfer), Math.floor(Date.now() / 300000)].join('-');
      if (ctx.query?.revision === marker) return json({ unchanged: true, revision: marker });
      const { items: catalogue, branches, hidden } = await source.publicCatalogue();
      return json({ catalogue, items: catalogue.filter(item => item.online), hidden, branches, methods, revision: marker });
    })],
    'POST /api/retail/order': [viaStore(async ctx => {
      const raw = object(ctx.body);
      const { id, token, branch } = raw;
      if (!validId(id) || typeof token !== 'string' || !tokenFormat.test(token) || !isBranch(branch))
        return error('Choose a branch and retry checkout.', 400);
      const exists = await find(id);
      if (exists) return authorizedTracking(exists, token) ? json(await status(exists)) : error('Order not found.', 404);
      const customer = text(raw.customer, 80);
      const contact = text(raw.contact, 30);
      const email = text(raw.email, 254);
      const address = text(raw.address, 180);
      const zone = text(raw.zone, 80);
      const billingAddress = text(raw.billingAddress, 180);
      if (raw.billingAddress !== undefined && (typeof raw.billingAddress !== 'string' || raw.billingAddress.trim().length > 180 ||
          (raw.delivery && !billingAddress)))
        return error('Enter a billing address or use the delivery address.', 400);
      const method = raw.paymentChoice;
      if (!customer || !contactPattern.test(contact) || typeof raw.delivery !== 'boolean')
        return error('Enter your name, contact number and fulfillment method.', 400);
      const payments = await paymentOptions();
      if (!(method === 'at-fulfillment' || (method === 'mobile-money' && payments.paystack) || (method === 'direct-transfer' && payments.wallet)))
        return error('Choose an available payment method.', 400);
      if (method === 'mobile-money' && !emailPattern.test(email)) return error('Enter an email address for mobile money.', 400);
      if (!Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > 12) return error('Choose up to 12 different products.', 400);
      const input = raw.lines.map(object).map(row => ({ id: text(row.id, 90), quantity: row.quantity, unitPrice: row.unitPrice }));
      if (new Set(input.map(line => line.id)).size !== input.length ||
          input.some(line => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(line.id) || !Number.isInteger(line.quantity) || Number(line.quantity) < 1 || Number(line.quantity) > 10))
        return error('Check your basket quantities.', 400);
      const [snapshot, state, products, stock] = await Promise.all([
        source.snapshot(), branchSettings(), Promise.all(input.map(item => source.product(item.id))), source.stock(branch, input.map(item => item.id)),
      ]);
      const setting = state.find(item => item.id === branch)!;
      if (!setting.open || (raw.delivery ? !setting.delivery || !address : !setting.pickup))
        return error('This branch or fulfillment method is unavailable. Check your delivery address.', 409);
      const lines: Order['lines'] = [];
      for (let i = 0; i < input.length; i++) {
        const product = products[i];
        const row = stock[i];
        const quantity = Number(input[i].quantity);
        if (!product?.online || product.visible === false || row.price === null || (row.quantity ?? 0) < quantity ||
            (input[i].unitPrice !== undefined && input[i].unitPrice !== row.price))
          return error('Availability changed. Refresh the store and review your basket.', 409);
        lines.push({ id: product.id, name: product.name, quantity, price: row.price });
      }
      const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
      const quote = raw.delivery ? quoteDelivery(publicZones(snapshot.availability, setting), zone, subtotal) : { valid: true, fee: 0 };
      if (!quote.valid || quote.fee === null || raw.total !== subtotal + quote.fee)
        return error('The price or delivery fee changed. Review your basket before continuing.', 409);
      const at = new Date().toISOString();
      const order: Order = { id, branch, customer, contact, reference: id.slice(0, 8).toUpperCase(), delivery: raw.delivery,
        lines, total: subtotal + quote.fee, fee: quote.fee, phase: 'received', createdAt: at, updatedAt: at, paidAt: null,
        payment: null, history: [{ action: 'Online order received', at, by: 'Storefront' }], version: 1,
        trackingHash: accountKey(token), paymentChoice: method, email: method === 'mobile-money' ? email : '',
        address: raw.delivery ? address : '', zone: raw.delivery ? zone : '',
        ...(raw.delivery && billingAddress ? { billingAddress } : {}),
        ...(method === 'direct-transfer' && payments.wallet ? { transferDestination: payments.wallet } : {}),
      };
      try {
        await db.transact([
          db.tx.add(orderIndex, [{ id, branch }]),
          db.tx.add(orderTable(branch), [order]),
        ]);
      } catch (failure) {
        if (isAppDatabaseError(failure) && ['AppDatabaseDuplicateId', 'AppDatabaseUnknownOutcome'].includes(failure.code)) {
          const prior = await find(id);
          if (prior && authorizedTracking(prior, token)) return json(await status(prior));
        }
        throw failure;
      }
      return json(await status(order), 201);
    }, 12)],
    'POST /api/retail/track': [viaStore(async ctx => {
      const raw = object(ctx.body);
      if (!validId(raw.id)) return error('Order not found.', 404);
      const order = await find(raw.id);
      if (!order || !authorizedTracking(order, raw.token)) return error('Order not found or link expired.', 404);
      if (raw.action === 'pay') {
        if (!['confirmed', 'preparing', 'ready'].includes(order.phase) || order.paymentChoice !== 'mobile-money' || order.paidAt || !order.email)
          return error('Payment is unavailable for this order.', 409);
        if (order.paymentUrl) return json({ url: order.paymentUrl });
        if (!order.paymentStarted) {
          const [reserved] = await source.writeOrder(order, { paymentStarted: true });
          if (!reserved) return error('Order changed. Try again.', 409);
          const url = await openMobileMoney(order.id, order.email, order.total);
          const current = await find(order.id);
          if (!current || !['confirmed', 'preparing', 'ready'].includes(current.phase))
            return error('The order changed while payment was starting. Contact the branch.', 409);
          const [saved] = await source.writeOrder(current, { paymentUrl: url });
          if (!saved) return error('The order changed while payment was starting. Contact the branch.', 409);
          return json({ url });
        }
        return error('Payment was already started. Check its status or contact the branch with your order number.', 409);
      }
      if (raw.action === 'verify') {
        await reconcile(order);
        return json(await status(await find(order.id) ?? order));
      }
      if (raw.action === 'transfer') {
        const reference = text(raw.reference, 80);
        if (!/^[a-z0-9][a-z0-9 ._/-]{3,79}$/i.test(reference)) return error('Enter the transaction reference from your wallet.', 400);
        if (!['confirmed', 'preparing', 'ready'].includes(order.phase) || order.paymentChoice !== 'direct-transfer' || order.paidAt)
          return error('This order cannot accept a transfer reference.', 409);
        if (order.transferReference === reference) return json(await status(order));
        const at = new Date().toISOString();
        const [saved] = await source.writeOrder(order, { transferReference: reference, updatedAt: at,
          history: [...order.history, { at, by: 'Storefront', action: 'Wallet reference submitted' }].slice(-40) });
        if (!saved) return error('The order changed. Refresh and try again.', 409);
        return json(await status({ ...order, transferReference: reference }));
      }
      if (raw.action !== 'status') return error('Unknown action.', 400);
      return json(await status(order));
    }, 60)],
    'POST /api/retail/paystack': [async (ctx: RouterContext) => {
      try {
        const signed = await signedPaymentReference(ctx.event ?? {});
        if (!signed) return error('Invalid signature.', 401);
        const id = signed.reference?.startsWith('dek450-') ? signed.reference.slice(7) : '';
        if (validId(id)) {
          const order = await find(id);
          if (order) await reconcile(order);
        }
        return json({ received: true });
      } catch {
        return error('Could not confirm payment.', 503);
      }
    }],
  };
}
