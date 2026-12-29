import { catalogueChange, readCatalogueRevision } from './catalogue-revision';
import { configuredSignInCode, matchesSignInCode } from './sign-in-code';
import { enrollmentEnabled, newAuthenticator, readAuthenticator, totpStep } from './staff-mfa';
import { randomUUID } from 'node:crypto';
import { branchSettings, paymentReceipt, publicZones, retailRoutes, settingsTable, type BranchSettings } from './retail';
import { db, error, json, storage, isAppDatabaseError, type RouterContext } from '@appdeploy/sdk';
import { accountBranches, accountKey, accountsTable, branchNames, isBranch, passwordFields, samePassword, type Account, type Actor, type Branch } from './management-auth';

type BaseItem = { id: string; name: string; brand?: string; pack?: string; category: string; searchText?: string; image?: string; label?: string; alt?: string; ingredients?: string[]; retailPickup?: boolean };
export type Product = { photos?: string[]; online?: boolean; visible?: boolean; id: string; name: string; category: string; brand: string; pack: string; description: string; version: number; updatedAt?: string; by?: string };
export type Stock = { id: string; price: number | null; quantity: number | null; threshold: number; version: number; updatedAt?: string; by?: string };
type Phase = 'received' | 'confirmed' | 'ready' | 'dispatched' | 'completed' | 'cancelled' | 'preparing' | 'transferred';
type Line = { id: string; name: string; quantity: number; price: number };
export type Order = {
  trackingHash?: string; paymentChoice?: 'at-fulfillment' | 'mobile-money' | 'direct-transfer';
  address?: string; zone?: string; email?: string; billingAddress?: string; transferReference?: string; paymentReference?: string;
  transferDestination?: { number: string; name: string }; paymentStarted?: boolean; paymentUrl?: string;
  refundAmount?: number; refundAt?: string; refundRequested?: string;
  cancelRequested?: string; transferRequested?: Branch;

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
  const cancels: Phase[] = order.paidAt ? [] : ['cancelled'];
  const canHandover = !order.paymentChoice || order.paymentChoice === 'at-fulfillment' || Boolean(order.paidAt);
  switch (order.phase) {
    case 'received': return ['confirmed', ...cancels];
    case 'confirmed': return ['preparing', ...cancels];
    case 'preparing': return ['ready', ...cancels];
    case 'ready': return [...(canHandover ? [order.delivery ? 'dispatched' as const : 'completed' as const] : []), ...cancels];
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

async function getRows<T>(name: string, ids: string[]) {
  const slices = Array.from({ length: Math.ceil(ids.length / 400) }, (_, i) => ids.slice(i * 400, (i + 1) * 400));
  return (await Promise.all(slices.map(slice => db.get<T>(name, slice, { consistent: true })))).flat();
}

const originalPhoto = '@catalogue-cover';

async function photoUrls(photos: string[]) {
  const paths = [...new Set(photos.filter(path => path !== originalPhoto))];
  if (!paths.length) return new Map<string, string>();
  const results = await Promise.allSettled(Array.from({ length: Math.ceil(paths.length / 50) }, (_, index) =>
    storage.url(paths.slice(index * 50, (index + 1) * 50))));
  return new Map(results.flatMap(result => result.status === 'fulfilled' ? result.value.map(item => [item.path, item.url] as const) : []));
}

function productPhotos(value: unknown, id: string) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5) return invalid('Choose up to five product images.');
  return value.map(content => {
    if (typeof content !== 'string' || content.length > 300000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content))
      return invalid('An image is too large or invalid. Select it again.');
    const bytes = Buffer.from(content, 'base64');
    if (bytes.length < 5 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 ||
        bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217)
      return invalid('An image could not be read. Select it again.');
    return { path: 'catalogue/' + id + '/' + randomUUID() + '.jpg', content, contentType: 'image/jpeg' };
  });
}

function coverImage(photos: string[] | undefined, urls: Map<string, string>, original?: string) {
  if (photos === undefined || photos[0] === originalPhoto) return original;
  return urls.get(photos[0]) ?? '';
}

function editProductPhotos(value: unknown, existing: string[], id: string) {
  if (!Array.isArray(value) || value.length > 5) return invalid('Choose up to five product images.');
  const used = new Set<number>();
  const files: ReturnType<typeof productPhotos> = [];
  const photos = value.map(entry => {
    if (typeof entry === 'number') {
      if (!Number.isInteger(entry) || entry < 0 || entry >= existing.length || used.has(entry))
        return invalid('Reload the product before editing its images.');
      used.add(entry);
      return existing[entry];
    }
    const [file] = productPhotos([entry], id);
    files.push(file);
    return file.path;
  });
  return { photos, files };
}

export function createCatalogue(storefrontFile: (name: 'catalog.json' | 'availability.json') => Promise<unknown>) {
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
  async function productImage(id: string) {
    return (await baseline()).items.find(item => item.id === id)?.image;
  }
  async function existingPhotos(product: Product) {
    return product.photos ?? (await productImage(product.id) ? [originalPhoto] : []);
  }
  async function getProduct(id: string) {
    const [saved] = await db.get<Product>(productsTable, [id], { consistent: true });
    if (saved) return saved;
    const snapshot = await baseline();
    const item = snapshot.items.find(entry => entry.id === id);
    return item ? { ...original(item), online: item.retailPickup === true && record(snapshot.availability[id]).pickup === true } : null;
  }
  function baseStock(snapshot: Awaited<ReturnType<typeof baseline>>, branch: Branch, id: string): Stock {
    const published = record(snapshot.availability[id]);
    const quantity = record(published.stock)[branch];
    const price = published.pricePesewas;
    return { id, price: typeof price === 'number' && Number.isInteger(price) && price > 0 ? price : null,
      quantity: typeof quantity === 'number' && Number.isInteger(quantity) && quantity >= 0 ? quantity : null, threshold: 5, version: 0 };
  }
  async function getStock(branch: Branch, ids: string[]) {
    if (!ids.length) return [];
    const [snapshot, rows] = await Promise.all([baseline(), getRows<Stock>(table(branch, 'stock'), ids)]);
    return ids.map((id, i) => rows[i] || baseStock(snapshot, branch, id));
  }

  async function managedProducts() {
    const [snapshot, revision] = await Promise.all([baseline(), readCatalogueRevision()]);
    // Include records created before the catalogue index was introduced.
    const legacy = (await readAll<Product>(productsTable, 450)).items.map(item => item.id);
    const ids = [...new Set([...snapshot.items.map(item => item.id), ...legacy, ...revision.products])];
    const items = (await getRows<Product>(productsTable, ids)).filter((item): item is Product => Boolean(item));
    return { items, truncated: false };
  }

  async function publicCatalogue() {
    const [snapshot, managed, settings] = await Promise.all([baseline(), managedProducts(), branchSettings()]);
    const baseItems = new Map(snapshot.items.map(item => [item.id, item]));
    const hidden = managed.items.filter(item => item.visible === false).map(item => item.id);
    const records = new Map(snapshot.items.map(item => [item.id, {
      ...original(item), online: item.retailPickup === true && record(snapshot.availability[item.id]).pickup === true,
    }]));
    for (const item of managed.items) {
      if (item.visible === false) records.delete(item.id);
      else if (baseItems.has(item.id) || item.visible === true || item.online === true) records.set(item.id, { ...item, online: item.online === true });
    }
    const covers = await photoUrls([...records.values()].flatMap(product => product.photos?.slice(0, 1) ?? []));
    const items = [...records.values()].map(({ id, name, brand, category, pack, description, online, photos }) => {
      const baseItem = baseItems.get(id);
      const { image, label, alt, ingredients } = baseItem ?? {};
      return { id, name, brand, category, pack, description, searchText: description, online: online === true,
        retailPickup: online === true, image: coverImage(photos, covers, image),
        label, alt, ingredients, hasPage: Boolean(baseItem) };
    });
    const ids = items.map(item => item.id);
    const branches = await Promise.all(settings.map(async settings => {
      const rows = await getStock(settings.id, ids);
      return { id: settings.id, open: settings.open, pickup: settings.pickup, delivery: settings.delivery,
        hours: settings.hours, zones: publicZones(snapshot.availability, settings),
        stock: Object.fromEntries(rows.map(row => [row.id, { price: row.price, quantity: row.quantity }])) };
    }));
    return { items, branches, hidden };
  }

  async function assistantCatalogue() {
    const { items, branches } = await publicCatalogue();
    const published = {
      ...Object.fromEntries(items.map(item => [item.id, {
        prices: Object.fromEntries(branches.map(branch => [branch.id, branch.stock[item.id]?.price ?? null])),
        stock: Object.fromEntries(branches.map(branch => [branch.id, branch.stock[item.id]?.quantity ?? null])),
        pickup: item.online,
      }])),
      _delivery: Object.fromEntries(branches.map(branch => [branch.id, {
        pickup: branch.open && branch.pickup, open: branch.open, hours: branch.hours, zones: branch.zones,
      }])),
    };
    return { items, published };
  }

  return { baseline, original, getProduct, productImage, existingPhotos, baseStock, getStock, managedProducts, publicCatalogue, assistantCatalogue };
}

export function managementRoutes(
  identify: (ctx: RouterContext) => Promise<Actor | null>,
  storefrontFile: (name: 'catalog.json' | 'availability.json') => Promise<unknown>,
  reservedEmail: string,
  throttle: (key: string, limit: number) => Promise<boolean>,
  catalogue = createCatalogue(storefrontFile)
) {
  const { baseline, original, getProduct, productImage, existingPhotos, getStock, managedProducts, publicCatalogue } = catalogue;
  function write(name: string, row: { id: string; version: number }, value: Record<string, unknown>) {
    const next = { ...value, id: row.id, version: row.version + 1 };
    return row.version === 0 ? db.tx.add(name, [next]) : db.tx.update(name, [{
      id: row.id, if: { version: row.version }, record: next,
    }], { patch: true });
  }
  const accountView = (account: Account, sharedCode: boolean) => {
    const { id, name, email, branch, active, temporary, version, updatedAt } = account;
    return { id, name, email, branch, branches: accountBranches(account), active, temporary: temporary || (!sharedCode && !account.authenticator), version, updatedAt };
  };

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
  const audit = (action: string, actor: Actor, branch?: Branch) => db.tx.add('pharmacy_management_activity', [{
    id: randomUUID(), action, branch: branch ?? 'all', by: actor.name, at: today(),
  }]);
  const orderView = ({ trackingHash, paymentUrl, transferDestination, ...order }: Order, actor: Actor) =>
    ({ ...order, transitions: transitions(order).filter(phase => phase !== 'cancelled' || actor.role === 'ceo') });
  return {
    ...retailRoutes({
      snapshot: baseline, product: getProduct, stock: getStock, throttle,
      publicCatalogue,
      writeOrder: (order, fields) => write(table(order.branch, 'orders'), order, fields),
    }),
    'GET /api/management': [safe(async (_ctx, actor) => {
      const me = actor.role === 'ceo' ? actor : { role: actor.role, branch: actor.branch, name: actor.name, temporary: actor.temporary, branches: actor.branches, sharedCode: actor.sharedCode };
      if (actor.role === 'branch' && actor.temporary) return reply({ me });
      const allowed = actor.role === 'ceo' ? branches : [actor.branch];
      const [snapshot, managed, accounts, data, settings, events] = await Promise.all([
        baseline(), managedProducts(),
        actor.role === 'ceo' ? readAll<Account>(accountsTable) : Promise.resolve({ items: [], truncated: false }),
        Promise.all(allowed.map(async branch => {
          const orders = await readAll<Order>(table(branch, 'orders'), 500);
          return { branch, orders };
        })),
        branchSettings(),
        actor.role === 'ceo' ? readAll<{ id: string; at: string; by: string; action: string; branch: string }>('pharmacy_management_activity', 300) : Promise.resolve({ items: [], truncated: false }),
      ]);
      const products = new Map(snapshot.items.map(item => [item.id, { ...original(item), image: item.image }]));
      const covers = await photoUrls(managed.items.flatMap(product => product.photos?.slice(0, 1) ?? []));
      for (const item of managed.items) {
        const { photos, ...details } = item;
        products.set(item.id, { ...details, image: coverImage(photos, covers, products.get(item.id)?.image) });
      }
      const sharedCode = actor.role === 'ceo' && Boolean(await configuredSignInCode().catch(() => null));
      const stockByBranch = await Promise.all(data.map(({ branch }) => getStock(branch, [...products.keys()])));
      return reply({ me, products: [...products.values()], accounts: accounts.items.map(item => accountView(item, sharedCode)),
        settings: settings.filter(item => allowed.includes(item.id)), events: events.items,
        limited: managed.truncated || accounts.truncated || events.truncated,
        branches: data.map(({ branch, orders }, index) => {
          return { id: branch, name: branchNames[branch], stock: stockByBranch[index],
            orders: orders.items.filter(order => order.phase !== 'transferred').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(order => orderView(order, actor)),
            limited: orders.truncated };
        }) });
    }, true)],
    'POST /api/management': [safe(async (ctx, actor) => {
      const raw = record(ctx.body);
      if (raw.action === 'enroll-mfa') {
        if (actor.role !== 'branch' || !actor.temporary || actor.sharedCode) return error('Setup is unavailable.', 403);
        const [account] = await db.get<Account>(accountsTable, [actor.id], { consistent: true });
        if (!account?.active || account.sessionHash !== actor.sessionHash) return error('Sign in again.', 401);
        if (account.pendingAuthenticator) return reply({ seed: await readAuthenticator(account.pendingAuthenticator) });
        const { seed, encrypted } = await newAuthenticator();
        const [saved] = await db.tx.update(accountsTable, [{ id: actor.id,
          if: { active: true, version: actor.version, sessionHash: actor.sessionHash, pendingAuthenticator: account.pendingAuthenticator },
          record: { pendingAuthenticator: encrypted },
        }], { patch: true });
        return saved ? reply({ seed }) : error('Setup changed. Retry.', 409);
      }
      if (raw.action === 'password') {
        if (actor.role !== 'branch') return error('Use the existing CEO password management.', 403);
        const [account] = await db.get<Account>(accountsTable, [actor.id], { consistent: true });
        if (!account || typeof raw.password !== 'string') return error('Enter a new password.', 400);
        if (!(await throttle('mfa_' + actor.id, 12))) return error('Too many attempts. Try again in 15 minutes.', 429);
        const signInCode = await configuredSignInCode();
        if (Boolean(signInCode) !== actor.sharedCode) return error('Sign in again to continue.', 401);
        let authenticatorUpdate = {};
        if (signInCode) {
          if (!matchesSignInCode(signInCode, raw.code)) return error('Enter the current sign-in code.', 400);
          if (matchesSignInCode(signInCode, raw.password)) return error('Choose a personal password different from the sign-in code.', 400);
        } else {
          const authenticator = account.pendingAuthenticator ?? account.authenticator;
          if (!authenticator) return error('Set up your authenticator first.', 400);
          const step = totpStep(await readAuthenticator(authenticator), raw.code, account.pendingAuthenticator ? -1 : account.mfaStep);
          if (step === null) return error('Enter a current six-digit authenticator code.', 400);
          authenticatorUpdate = { authenticator, pendingAuthenticator: null, mfaStep: step };
        }
        if (!actor.temporary && (typeof raw.current !== 'string' || raw.current.length > 256 || !(await samePassword(raw.current, account))))
          return error('Enter your current password.', 400);
        const credential = await passwordFields(raw.password);
        if (await samePassword(raw.password, account)) return error('Choose a password different from your current password.', 400);
        const [saved] = await db.tx.update(accountsTable, [{ id: actor.id,
          if: { version: actor.version, sessionHash: actor.sessionHash, active: true },
          record: { ...credential, ...authenticatorUpdate, signInCodeProof: null, temporary: false, sessionExpires: 0, sessionHash: '',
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
        const assigned = Array.isArray(raw.branches) ? Array.from(new Set(raw.branches.filter(isBranch))) : isBranch(raw.branch) ? [raw.branch] : [];
        if (!assigned.length || typeof raw.active !== 'boolean') invalid('Choose a branch and account status.');
        const current = version(raw.version);
        const [prior] = await db.get<Account>(accountsTable, [id], { consistent: true });
        if (current !== (prior?.version || 0)) return error('Reload the account before saving.', 409);
        if (!prior && (await readAll<Account>(accountsTable, 100)).items.length >= 100) return error('The branch account limit is 100.', 409);
        if (raw.password || !prior) {
          const signInCode = await configuredSignInCode();
          if (!(signInCode || await enrollmentEnabled())) return error('Configure staff sign-in before issuing passwords.', 409);
          if (matchesSignInCode(signInCode, raw.password)) return error('Choose a temporary password different from the sign-in code.', 400);
        }
        const credential = raw.password || !prior ? { ...await passwordFields(raw.password), temporary: true, authenticator: null, pendingAuthenticator: null, mfaStep: -1 } : {};
        const result = write(accountsTable, { id, version: current }, {
          email, name, branch: assigned[0], branches: assigned, activeBranch: assigned[0], active: raw.active, ...credential, updatedAt: today(), sessionExpires: 0, sessionHash: '',
        });
        await db.transact([result, audit(prior ? 'Staff account updated' : 'Staff account created', actor, isBranch(raw.branch) ? raw.branch : undefined)]);
        return reply({ saved: true });
      }
      if (raw.action === 'product-photos') {
        ceo(actor);
        const product = await getProduct(slug(raw.id));
        if (!product || product.version !== version(raw.version))
          return error('This product has changed. Refresh the catalogue and reopen it.', 409);
        const photos = await existingPhotos(product);
        const urls = await photoUrls(photos);
        const baseImage = photos.includes(originalPhoto) ? await productImage(product.id) : undefined;
        return reply({
          online: product.online === true,
          photos: photos.map(path => ({ image: (path === originalPhoto ? baseImage : urls.get(path)) ?? '' })),
        });
      }
      if (raw.action === 'product') {
        ceo(actor);
        const id = slug(raw.id);
        const prior = await getProduct(id);
        const current = version(raw.version);
        if (current !== (prior?.version || 0) || (prior && raw.create === true) || (!prior && raw.create !== true))
          return error('This product code is already used or the record has changed. Reload.', 409);
        if (!prior && (await readAll<Product>(productsTable, 430)).items.length >= 430) return error('The managed catalogue limit is 430 products.', 409);
        const startingBranch = raw.initialStock === undefined ? null : scoped(actor, record(raw.initialStock).branch);
        if (startingBranch && prior) return error('Use branch stock controls to adjust existing products.', 400);
        const stockData = record(raw.initialStock);
        const price = startingBranch ? integer(stockData.price, 'Price', 1, 100000000) : null;
        const quantity = startingBranch ? integer(stockData.quantity, 'Quantity', 0, 999999) : null;
        if (prior && raw.photos !== undefined) return error('This image upload is only available when adding a product.', 400);
        if (!prior && raw.photoEdits !== undefined) return error('Save the new product before editing its existing images.', 400);
        const edits = prior && raw.photoEdits !== undefined
          ? editProductPhotos(raw.photoEdits, await existingPhotos(prior), id) : undefined;
        const files = edits?.files ?? productPhotos(raw.photos, id);
        const photos = edits?.photos ?? (files.length ? files.map(file => file.path) : undefined);
        const details = {
          name: field(raw.name, 'Name', 120, true), category: field(raw.category, 'Category', 80, true),
          brand: field(raw.brand, 'Brand', 80), pack: field(raw.pack, 'Pack size', 100),
          description: field(raw.description, 'Description', 800), online: raw.online === true,
          visible: typeof raw.visible === 'boolean' ? raw.visible : prior?.visible !== false, updatedAt: today(), by: actor.name,
        };
        if (files.length) {
          if (!(await throttle('product-photos_' + reservedEmail, 20))) return error('Too many image uploads. Try again in 15 minutes.', 429);
          const written = await storage.write(files);
          if (written.length !== files.length || written.some(value => !value)) {
            await storage.delete(files.map(file => file.path)).catch(() => {});
            return error('Product images could not be saved. Your draft is still open. Try again.', 503);
          }
        }
        const productWrite = write(productsTable, { id, version: current }, {
          ...details, ...(photos !== undefined ? { photos } : {}),
        });
        const stockWrites = startingBranch ? [write(table(startingBranch, 'stock'), { id, version: 0 }, {
          price, quantity, threshold: 5, updatedAt: today(), by: actor.name,
        })] : [];
        try {
          const { operation } = await catalogueChange(id);
          await db.transact([productWrite, ...stockWrites, audit('Product updated · ' + id, actor, startingBranch ?? undefined), operation]);
        } catch (failure) {
          if (files.length && isAppDatabaseError(failure) && ['AppDatabaseConditionFailed', 'AppDatabaseConflict', 'AppDatabaseDuplicateId'].includes(failure.code))
            await storage.delete(files.map(file => file.path)).catch(() => {});
          throw failure;
        }
        return reply({ saved: true });
      }
      if (raw.action === 'record-export' && raw.branch === 'all') {
        ceo(actor);
        const period = integer(raw.period, 'Report period', 1, 366);
        const [saved] = await audit('All-branch finance totals exported · ' + period + ' days', actor);
        return saved ? reply({ saved: true }) : error('Export could not be logged.', 503);
      }
      const branch = scoped(actor, raw.branch);
      const stockTable = table(branch, 'stock');
      const ordersTable = table(branch, 'orders');
      if (raw.action === 'record-export') {
        const period = integer(raw.period, 'Report period', 1, 366);
        const [saved] = await audit('Finance totals exported · ' + period + ' days', actor, branch);
        return saved ? reply({ saved: true }) : error('Export could not be logged.', 503);
      }
      if (raw.action === 'branch-settings') {
        ceo(actor);
        const [current] = await db.get<BranchSettings>(settingsTable, [branch], { consistent: true });
        const base = current ?? { id: branch, version: 0 };
        if (version(raw.version) !== base.version) return error('Reload branch settings before saving.', 409);
        if (typeof raw.open !== 'boolean' || typeof raw.pickup !== 'boolean' || typeof raw.delivery !== 'boolean')
          return error('Choose the branch and fulfillment settings.', 400);
        let zones = current?.zones;
        if (raw.zones === null) zones = null;
        else if (Array.isArray(raw.zones)) {
          if (raw.zones.length > 15) return error('Use no more than 15 delivery zones.', 400);
          zones = raw.zones.map(value => {
            const row = record(value);
            return [field(row.name, 'Zone name', 75, true), row.fee === null ? null : integer(row.fee, 'Zone fee', 0, 1000000)];
          });
          if (new Set(zones.map(([name]) => name.toLowerCase())).size !== zones.length) return error('Use a unique name for each delivery zone.', 400);
        }
        const { operation } = await catalogueChange();
        await db.transact([write(settingsTable, base, { open: raw.open, pickup: raw.pickup, delivery: raw.delivery,
          hours: field(raw.hours, 'Business hours', 80, true), ...(zones === undefined ? {} : { zones }) }), audit('Branch hours and fulfillment updated', actor, branch), operation]);
        return reply({ saved: true });
      }
      if (raw.action === 'stock') {
        const id = slug(raw.id);
        if (!(await getProduct(id))) return error('Product not found.', 404);
        const [row] = await getStock(branch, [id]);
        if (version(raw.version) !== row.version) return error('Stock changed. Reload before saving.', 409);
        const price = raw.price === null ? null : integer(raw.price, 'Price', 1, 100000000);
        if (actor.role !== 'ceo' && price !== row.price) return error('Only the CEO can change branch prices.', 403);
        const reason = field(raw.reason, 'Adjustment reason', 120, true);
        const stockWrite = write(stockTable, row, {
          quantity: raw.quantity === null ? null : integer(raw.quantity, 'Quantity', 0, 999999),
          price,
          threshold: integer(raw.threshold, 'Low-stock threshold', 0, 999999), updatedAt: today(), by: actor.name,
        });
        const { operation } = await catalogueChange();
        await db.transact([stockWrite, audit('Stock or price updated · ' + id + ' · ' + reason, actor, branch), operation]);
        return reply({ saved: true });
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
      if (order.phase === 'transferred') return error('This order moved to another branch.', 409);
      if (raw.action === 'request-cancel' || raw.action === 'request-refund' || raw.action === 'request-transfer') {
        const reason = field(raw.reason, 'Reason', 120, true);
        const cancellation = raw.action === 'request-cancel';
        const refund = raw.action === 'request-refund';
        if (cancellation ? !transitions(order).includes('cancelled') : refund ? !order.paidAt || Boolean(order.refundAt)
          : order.phase !== 'received' || order.delivery || !isBranch(raw.destination) || raw.destination === branch)
          return error('This request is unavailable for the order.', 409);
        const [saved] = await write(ordersTable, order, { updatedAt: at,
          ...(cancellation ? { cancelRequested: reason } : refund ? { refundRequested: reason } : { transferRequested: raw.destination }),
          history: [...order.history, { at, by: actor.name, action: raw.action + ' · ' + reason }].slice(-40),
        });
        return saved ? reply({ saved: true }) : error('Order changed. Reload before saving.', 409);
      }
      if (raw.action === 'dismiss-request') {
        ceo(actor);
        const reasons = { cancel: 'cancelRequested', refund: 'refundRequested', transfer: 'transferRequested' } as const;
        const key = typeof raw.kind === 'string' && Object.hasOwn(reasons, raw.kind) ? reasons[raw.kind as keyof typeof reasons] : null;
        if (!key || !order[key]) return error('This request has already been handled.', 409);
        const reason = field(raw.reason, 'Decision reason', 120, true);
        const [saved] = await write(ordersTable, order, { [key]: null, updatedAt: at,
          history: [...order.history, { at, by: actor.name, action: 'Request declined · ' + reason }].slice(-40),
        });
        return saved ? reply({ saved: true }) : error('Order changed. Reload before saving.', 409);
      }
      if (raw.action === 'transfer') {
        ceo(actor);
        const destination = scoped(actor, raw.destination);
        if (order.phase !== 'received' || order.paidAt || destination === branch || order.delivery || order.history.some(event => event.action.startsWith('Pickup moved to ')))
          return error('Only unpaid pickup orders awaiting confirmation can move to another branch.', 409);
        const target = await getStock(destination, order.lines.map(line => line.id));
        if (target.some((row, index) => row.price !== order.lines[index].price || (row.quantity ?? 0) < order.lines[index].quantity))
          return error('The new branch must have matching prices and enough stock. Ask the customer to reorder if the total differs.', 409);
        const targetBranch = (await branchSettings()).find(item => item.id === destination);
        if (!targetBranch?.open || !targetBranch.pickup) return error('Pickup is currently unavailable at that branch.', 409);
        const events = [...order.history, { at, by: actor.name, action: 'Pickup moved to ' + branchNames[destination] }].slice(-40);
        await db.transact([
          write(ordersTable, order, { phase: 'transferred', updatedAt: at, history: events }),
          db.tx.add(table(destination, 'orders'), [{ ...order, branch: destination, version: 1, updatedAt: at, history: events, transferRequested: null }]),
          audit('Pickup order transferred · ' + order.reference, actor, branch),
        ]);
        return reply({ saved: true });
      }
      if (raw.action === 'record-refund') {
        ceo(actor);
        if (!order.paidAt || order.refundAt) return error('This order cannot receive a refund record.', 409);
        const refundAmount = integer(raw.amount, 'Refund amount', 1, order.total);
        const reference = field(raw.reference, 'Refund confirmation reference', 80, true);
        await db.transact([
          write(ordersTable, order, { refundAmount, refundAt: at, refundReference: reference, refundRequested: null, updatedAt: at,
            history: [...order.history, { at, by: actor.name, action: 'Completed refund recorded' }].slice(-40) }),
          paymentReceipt('refund', reference, order),
          audit('Refund recorded · ' + order.reference, actor, branch),
        ]);
        return reply({ saved: true });
      }
      if (raw.action === 'record-payment' || raw.action === 'correct-payment' || raw.action === 'verify-transfer') {
        const correction = raw.action === 'correct-payment';
        if (correction) ceo(actor);
        const transfer = raw.action === 'verify-transfer';
        if (transfer ? order.paymentChoice !== 'direct-transfer' : (order.paymentChoice && order.paymentChoice !== 'at-fulfillment'))
          return error('This payment must be verified through its original channel.', 409);
        if (order.refundAt) return error('A refunded payment cannot be corrected.', 409);
        if (order.phase === 'cancelled' || order.phase === 'received' || Boolean(order.paidAt) !== correction)
          return error('Payment cannot be updated for this order.', 409);
        const method = transfer ? 'Direct mobile money transfer' : correction ? null : field(raw.method, 'Payment method', 40, true);
        if (!correction && !transfer && !['Cash', 'Mobile money', 'Card', 'Bank transfer', 'Other'].includes(method || '')) invalid('Choose a payment method.');
        const reason = correction ? field(raw.reason, 'Correction reason', 120, true) : '';
        const reference = transfer ? field(raw.reference, 'Wallet confirmation reference', 80, true) : '';
        if (transfer && (!/^[a-z0-9][a-z0-9 ._/-]{3,79}$/i.test(reference) ||
            integer(raw.amount, 'Amount received', 0, order.total) !== order.total))
          return error('Match the wallet reference and full amount before recording payment.', 409);
        const paymentWrite = write(ordersTable, order, { paidAt: correction ? null : at, payment: method,
          paymentReference: reference || null, updatedAt: at,
          history: [...order.history, { at, by: actor.name, action: correction ? 'Payment record corrected · ' + reason : 'Payment recorded · ' + method }].slice(-40) });
        if (transfer) await db.transact([paymentWrite, paymentReceipt('direct', reference, order)]);
        else if (!(await paymentWrite)[0]) return error('Order changed. Reload before saving.', 409);
        return reply({ saved: true });
      }
      if (raw.action !== 'transition') return error('Unknown action.', 400);
      const next = raw.status as Phase;
      if (next === 'cancelled') ceo(actor);
      if (!transitions(order).includes(next)) return error('This status transition is unavailable.', 409);
      if (next === 'confirmed' && order.trackingHash) {
        const config = (await branchSettings()).find(item => item.id === branch);
        if (!config?.open || (order.delivery ? !config.delivery : !config.pickup))
          return error('The fulfillment method is currently paused at this branch.', 409);
      }
      const change = next === 'confirmed' ? -1 : next === 'cancelled' && order.phase !== 'received' ? 1 : 0;
      const orderUpdate = write(ordersTable, order, { phase: next, updatedAt: at, ...(next === 'cancelled' ? { cancelRequested: null } : {}), history: [...order.history, {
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
      const { operation } = await catalogueChange();
      await db.transact([orderUpdate, ...adjustments, operation]);
      return reply({ saved: true });
    }, true)],
  };
}
