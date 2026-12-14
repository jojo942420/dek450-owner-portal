import { db, error, json, isAppDatabaseError, type RouterContext } from '@appdeploy/sdk';
import { accountKey, accountsTable, branchNames, isBranch, passwordFields, samePassword, type Account, type Actor, type Branch } from './management-auth';

type BaseItem = { id: string; name: string; brand?: string; pack?: string; category: string; searchText?: string };
type Product = { id: string; name: string; category: string; brand: string; pack: string; description: string; version: number; updatedAt?: string; by?: string };
type Stock = { id: string; price: number | null; quantity: number | null; threshold: number; version: number; updatedAt?: string; by?: string };
type Phase = 'received' | 'confirmed' | 'ready' | 'dispatched' | 'completed' | 'cancelled';
type Line = { id: string; name: string; quantity: number; price: number };
type Order = {
  id: string; branch: Branch; customer: string; contact: string; reference: string; delivery: boolean;
  fee: number; lines: Line[]; total: number; phase: Phase; createdAt: string; updatedAt: string;
  paidAt: string | null; payment: string | null; history: { action: string; at: string; by: string }[];
  version: number;
};
const productsTable = 'pharmacy_products';
const table = (branch: Branch, type: 'stock' | 'orders') => 'pharmacy_' + branch + '_' + type;
const branches = Object.keys(branchNames) as Branch[];
const today = () => new Date().toISOString();
const readable = { 'Cache-Control': 'no-store, private', 'X-Robots-Tag': 'noindex, nofollow' };
function reply(value: unknown) {
  const result = json(value);
  return { ...result, headers: { ...result.headers, ...readable } };
}
class Invalid extends Error {}
const invalid = (message: string): never => { throw new Invalid(message); };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
function field(value: unknown, label: string, limit: number, required = false) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length > limit || (required && !s)) invalid(label + ' is invalid.');
  return s;
}
function integer(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return invalid(label + ' is invalid.');
  return value;
}
const version = (value: unknown) => integer(value, 'Record version', 0, 100000000);
const slug = (value: unknown) => {
  const id = field(value, 'Product code', 90, true);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || ['constructor', 'prototype'].includes(id)) invalid('Use lowercase letters, numbers and hyphens for the product code.');
  return id;
};
const orderId = (value: unknown) => {
  const id = field(value, 'Order ID', 36, true);
  if (!/^[a-f0-9-]{36}$/.test(id)) invalid('Invalid order ID.');
  return id;
};
function scoped(actor: Actor, value: unknown): Branch {
  if (!isBranch(value) || (actor.role === 'branch' && actor.branch !== value)) return invalid('This branch is outside your access.');
  return value;
}
function ceo(actor: Actor) {
  if (actor.role !== 'ceo') invalid('This action requires CEO access.');
}
function transitions(order: Order): Phase[] {
  switch (order.phase) {
    case 'received': return ['confirmed', 'cancelled'];
    case 'confirmed': return [order.delivery ? 'dispatched' : 'ready', ...(!order.paidAt ? ['cancelled' as const] : [])];
    case 'ready': return ['completed', ...(!order.paidAt ? ['cancelled' as const] : [])];
    case 'dispatched': return ['completed'];
    default: return [];
  }
}
async function readAll<T extends { id: string }>(name: string, max = 500) {
  const items: T[] = [];
  let nextToken: string | undefined;
  do {
    const page = await db.list<T>(name, { nextToken, limit: Math.min(100, max - items.length) });
    items.push(...page.items as T[]);
    nextToken = page.nextToken;
  } while (nextToken && items.length < max);
  return { items, truncated: Boolean(nextToken) };
}

export function managementRoutes(
  identify: (ctx: RouterContext) => Promise<Actor | null>,
  storefrontFile: (name: 'catalog.json' | 'availability.json') => Promise<unknown>,
  reservedEmail: string
) {
  let base: { items: BaseItem[]; availability: Record<string, unknown>; expires: number } | undefined;
  async function baseline() {
    if (base && base.expires > Date.now()) return base;
    const [items, availability] = await Promise.all([storefrontFile('catalog.json'), storefrontFile('availability.json')]);
    if (!Array.isArray(items) || !availability || typeof availability !== 'object' || Array.isArray(availability))
      throw new Error('Invalid storefront data');
    base = { items: items as BaseItem[], availability: record(availability), expires: Date.now() + 60000 };
    return base;
  }
  const original = (item: BaseItem): Product => ({
    id: item.id, name: item.name, brand: item.brand || '', category: item.category,
    pack: item.pack || '', description: item.searchText || '', version: 0,
  });
  async function getProduct(id: string) {
    const [saved] = await db.get<Product>(productsTable, [id], { consistent: true });
    if (saved) return saved;
    const item = (await baseline()).items.find(entry => entry.id === id);
    return item ? original(item) : null;
  }
  function baseStock(snapshot: Awaited<ReturnType<typeof baseline>>, branch: Branch, id: string): Stock {
    const published = record(snapshot.availability[id]);
    const quantity = record(published.stock)[branch];
    const price = published.pricePesewas;
    return { id, price: typeof price === 'number' && Number.isInteger(price) && price > 0 ? price : null,
      quantity: typeof quantity === 'number' && Number.isInteger(quantity) && quantity >= 0 ? quantity : null, threshold: 5, version: 0 };
  }
  async function getStock(branch: Branch, ids: string[]) {
    const [snapshot, rows] = await Promise.all([baseline(), db.get<Stock>(table(branch, 'stock'), ids, { consistent: true })]);
    return ids.map((id, i) => rows[i] || baseStock(snapshot, branch, id));
  }
  function write(name: string, row: { id: string; version: number }, value: Record<string, unknown>) {
    const next = { ...value, id: row.id, version: row.version + 1 };
    return row.version === 0 ? db.tx.add(name, [next]) : db.tx.update(name, [{
      id: row.id, if: { version: row.version }, record: next,
    }], { patch: true });
  }
  const accountView = ({ id, name, email, branch, active, temporary, version, updatedAt }: Account) =>
    ({ id, name, email, branch, active, temporary, version, updatedAt });

  const safe = (action: (ctx: RouterContext, actor: Actor) => Promise<ReturnType<typeof json>>, allowTemporary = false) => async (ctx: RouterContext) => {
    try {
      const actor = await identify(ctx);
      if (!actor) return error('Sign in to continue.', 401);
      if (actor.role === 'branch' && actor.temporary && !allowTemporary) return error('Change your temporary password to continue.', 403);
      return await action(ctx, actor);
    } catch (failure) {
      if (failure instanceof Invalid || (failure instanceof Error && failure.message.startsWith('Use a password'))) return error(failure.message, 400);
      if (isAppDatabaseError(failure) && ['AppDatabaseConditionFailed', 'AppDatabaseConflict', 'AppDatabaseDuplicateId'].includes(failure.code))
        return error('Another update changed this record. Reload and try again.', 409);
      if (isAppDatabaseError(failure) && failure.code === 'AppDatabaseUnknownOutcome')
        return error('The save could not be confirmed. Reload and check before trying again.', 503);
      return error('Could not complete the request. Please retry.', 503);
    }
  };
  return {
    'GET /api/management': [safe(async (_ctx, actor) => {
      const me = actor.role === 'ceo' ? actor : { role: actor.role, branch: actor.branch, name: actor.name, temporary: actor.temporary };
      if (actor.role === 'branch' && actor.temporary) return reply({ me });
      const allowed = actor.role === 'ceo' ? branches : [actor.branch];
      const [snapshot, managed, accounts, data] = await Promise.all([
        baseline(), readAll<Product>(productsTable),
        actor.role === 'ceo' ? readAll<Account>(accountsTable) : Promise.resolve({ items: [], truncated: false }),
        Promise.all(allowed.map(async branch => {
          const [stock, orders] = await Promise.all([readAll<Stock>(table(branch, 'stock')), readAll<Order>(table(branch, 'orders'), 500)]);
          return { branch, stock, orders };
        })),
      ]);
      const products = new Map(snapshot.items.map(item => [item.id, original(item)]));
      for (const item of managed.items) products.set(item.id, item);
      return reply({ me, products: [...products.values()], accounts: accounts.items.map(accountView),
        limited: managed.truncated || accounts.truncated,
        branches: data.map(({ branch, stock, orders }) => {
          const byId = new Map(stock.items.map(item => [item.id, item]));
          return { id: branch, name: branchNames[branch], stock: [...products.keys()].map(id => byId.get(id) || baseStock(snapshot, branch, id)),
            orders: orders.items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(order => ({ ...order, transitions: transitions(order) })),
            limited: orders.truncated || stock.truncated };
        }) });
    }, true)],
    'POST /api/management': [safe(async (ctx, actor) => {
      const raw = record(ctx.body);
      if (raw.action === 'password') {
        if (actor.role !== 'branch') return error('Use the existing CEO password management.', 403);
        const [account] = await db.get<Account>(accountsTable, [actor.id], { consistent: true });
        if (!account || typeof raw.password !== 'string') return error('Enter a new password.', 400);
        const credential = passwordFields(raw.password);
        if (samePassword(raw.password, account)) return error('Choose a password different from your current password.', 400);
        const [saved] = await db.tx.update(accountsTable, [{ id: actor.id,
          if: { version: actor.version, sessionHash: actor.sessionHash, active: true },
          record: { ...credential, temporary: false, sessionExpires: 0, sessionHash: '',
            version: actor.version + 1, updatedAt: today() },
        }], { patch: true });
        return saved ? reply({ signInAgain: true }) : error('Sign in again to continue.', 401);
      }
      if (actor.role === 'branch' && actor.temporary) return error('Change your temporary password to continue.', 403);
      if (raw.action === 'account') {
        ceo(actor);
        const email = field(raw.email, 'Email', 254, true).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === reservedEmail) invalid('Choose a different, valid branch email.');
        const id = accountKey(email);
        const name = field(raw.name, 'Account name', 80, true);
        if (!isBranch(raw.branch) || typeof raw.active !== 'boolean') invalid('Choose a branch and account status.');
        const current = version(raw.version);
        const [prior] = await db.get<Account>(accountsTable, [id], { consistent: true });
        if (current !== (prior?.version || 0)) return error('Reload the account before saving.', 409);
        if (!prior && (await readAll<Account>(accountsTable, 100)).items.length >= 100) return error('The branch account limit is 100.', 409);
        const credential = raw.password || !prior ? { ...passwordFields(raw.password), temporary: true } : {};
        const result = await write(accountsTable, { id, version: current }, {
          email, name, branch: raw.branch, active: raw.active, ...credential, updatedAt: today(), sessionExpires: 0, sessionHash: '',
        });
        if (!result[0]) return error('Reload the account before saving.', 409);
        return reply({ saved: true });
      }
      if (raw.action === 'product') {
        ceo(actor);
        const id = slug(raw.id);
        const prior = await getProduct(id);
        const current = version(raw.version);
        if (current !== (prior?.version || 0) || (prior && raw.create === true) || (!prior && raw.create !== true))
          return error('This product code is already used or the record has changed. Reload.', 409);
        if (!prior && (await readAll<Product>(productsTable, 430)).items.length >= 430) return error('The managed catalogue limit is 430 products.', 409);
        const [saved] = await write(productsTable, { id, version: current }, {
          name: field(raw.name, 'Name', 120, true), category: field(raw.category, 'Category', 80, true),
          brand: field(raw.brand, 'Brand', 80), pack: field(raw.pack, 'Pack size', 100),
          description: field(raw.description, 'Description', 800), updatedAt: today(), by: actor.name,
        });
        return saved ? reply({ saved: true }) : error('Reload the product before saving.', 409);
      }
      const branch = scoped(actor, raw.branch);
      const stockTable = table(branch, 'stock');
      const ordersTable = table(branch, 'orders');
      if (raw.action === 'stock') {
        const id = slug(raw.id);
        if (!(await getProduct(id))) return error('Product not found.', 404);
        const [row] = await getStock(branch, [id]);
        if (version(raw.version) !== row.version) return error('Stock changed. Reload before saving.', 409);
        const [saved] = await write(stockTable, row, {
          quantity: raw.quantity === null ? null : integer(raw.quantity, 'Quantity', 0, 999999),
          price: raw.price === null ? null : integer(raw.price, 'Price', 1, 100000000),
          threshold: integer(raw.threshold, 'Low-stock threshold', 0, 999999), updatedAt: today(), by: actor.name,
        });
        return saved ? reply({ saved: true }) : error('Stock changed. Reload before saving.', 409);
      }
      const id = orderId(raw.id);
      if (raw.action === 'create-order') {
        if (!Array.isArray(raw.lines) || raw.lines.length < 1 || raw.lines.length > 12) return error('Enter 1 to 12 product lines.', 400);
        const request = raw.lines.map(value => ({ id: slug(record(value).id), quantity: integer(record(value).quantity, 'Line quantity', 1, 999) }));
        if (new Set(request.map(line => line.id)).size !== request.length) return error('Combine duplicate product lines.', 400);
        const productIds = request.map(line => line.id);
        const [products, stock] = await Promise.all([Promise.all(productIds.map(getProduct)), getStock(branch, productIds)]);
        const lines = request.map((line, index) => {
          const product = products[index];
          const price = stock[index].price;
          if (!product || price === null) return invalid('Each product needs a recorded branch price.');
          return { ...line, name: product.name, price };
        });
        if (typeof raw.delivery !== 'boolean') invalid('Choose pickup or delivery.');
        const fee = raw.delivery ? integer(raw.fee, 'Delivery fee', 0, 1000000) : 0;
        const at = today();
        const total = lines.reduce((sum, line) => sum + line.quantity * line.price, fee);
        const [saved] = await db.tx.add(ordersTable, [{ id, branch, lines, total, fee, delivery: raw.delivery,
          customer: field(raw.customer, 'Customer name', 80, true), contact: field(raw.contact, 'Contact', 80),
          reference: field(raw.reference, 'Request reference', 100), createdAt: at, updatedAt: at, phase: 'received',
          paidAt: null, payment: null, version: 1, history: [{ at, action: 'Order recorded', by: actor.name }],
        }]);
        return saved ? reply({ saved: true }) : error('This order is already recorded. Reload to check it.', 409);
      }
      const [order] = await db.get<Order>(ordersTable, [id], { consistent: true });
      if (!order || order.branch !== branch) return error('Order not found.', 404);
      if (version(raw.version) !== order.version) return error('Order changed. Reload before saving.', 409);
      const at = today();
      if (raw.action === 'record-payment' || raw.action === 'correct-payment') {
        const correction = raw.action === 'correct-payment';
        if (correction) ceo(actor);
        if (order.phase === 'cancelled' || order.phase === 'received' || Boolean(order.paidAt) !== correction)
          return error('Payment cannot be updated for this order.', 409);
        const method = correction ? null : field(raw.method, 'Payment method', 40, true);
        if (!correction && !['Cash', 'Mobile money', 'Card', 'Bank transfer', 'Other'].includes(method || '')) invalid('Choose a payment method.');
        const reason = correction ? field(raw.reason, 'Correction reason', 120, true) : '';
        const [saved] = await write(ordersTable, order, { paidAt: correction ? null : at, payment: method, updatedAt: at,
          history: [...order.history, { at, by: actor.name, action: correction ? 'Payment record corrected · ' + reason : 'Payment recorded · ' + method }].slice(-40) });
        return saved ? reply({ saved: true }) : error('Order changed. Reload before saving.', 409);
      }
      if (raw.action !== 'transition') return error('Unknown action.', 400);
      const next = raw.status as Phase;
      if (!transitions(order).includes(next)) return error('This status transition is unavailable.', 409);
      const change = next === 'confirmed' ? -1 : next === 'cancelled' && order.phase !== 'received' ? 1 : 0;
      const orderUpdate = write(ordersTable, order, { phase: next, updatedAt: at, history: [...order.history, {
        at, by: actor.name, action: 'Order ' + next,
      }].slice(-40) });
      if (!change) {
        const [saved] = await orderUpdate;
        return saved ? reply({ saved: true }) : error('Order changed. Reload before saving.', 409);
      }
      const rows = await getStock(branch, order.lines.map(line => line.id));
      const adjustments = rows.map((row, index) => {
        if (row.quantity === null || row.quantity + change * order.lines[index].quantity < 0)
          return invalid('Check recorded stock for ' + order.lines[index].name + ' before changing this order.');
        const quantity = row.quantity + change * order.lines[index].quantity;
        return write(stockTable, row, { ...row, quantity, updatedAt: at, by: actor.name });
      });
      await db.transact([orderUpdate, ...adjustments]);
      return reply({ saved: true });
    }, true)],
  };
}
