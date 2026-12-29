import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const businesses = ['dek450', 'pkgreen'];
const orderIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,89}$/;
const referencePattern = /^test-(?:dek450|pkgreen)-[a-f0-9]{32}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

function equal(left, right) {
  const a = Buffer.from(left || '');
  const b = Buffer.from(right || '');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw fail(413, 'Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parse(raw) {
  try {
    const value = JSON.parse(raw);
    if (!value || Array.isArray(value) || typeof value !== 'object') throw Error();
    return value;
  } catch {
    throw fail(400, 'Invalid JSON.');
  }
}

function reply(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

export function requestJson(url, key, payload, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
    const headers = { Authorization: 'Bearer ' + key, Accept: 'application/json' };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = body.length;
    }
    const request = httpsRequest(url, { method: body ? 'POST' : 'GET', headers,
      signal: AbortSignal.timeout(timeout) }, async response => {
      try {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          response.resume();
          throw Error('HTTP ' + response.statusCode);
        }
        resolve(parse(await readBody(response)));
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
    request.end(body);
  });
}

function provider(key) {
  return async (path, payload) => {
    try {
      const result = await requestJson('https://api.paystack.co/transaction/' + path, key, payload);
      if (result.status !== true || !result.data) throw Error();
      return result.data;
    } catch {
      throw fail(502, 'Paystack could not confirm this request.');
    }
  };
}

export function handler({ accounts, orders }) {
  return async (request, response) => {
    try {
      const { pathname: incomingPath } = new URL(request.url, 'http://localhost');
      const mount = '/paystack-test';
      const pathname = incomingPath.startsWith(mount + '/') ? incomingPath.slice(mount.length) : incomingPath;
      if (request.method === 'GET' && pathname === '/healthz') return reply(response, 200, { mode: 'test' });
      const [, merchant, action, id] = /^\/v1\/(dek450|pkgreen)\/(checkout|orders|webhook)(?:\/([^/]+))?$/.exec(pathname) || [];
      const account = accounts[merchant];
      if (!account) throw fail(404, 'Not found.');

      if (request.method === 'POST' && action === 'webhook' && !id) {
        const raw = await readBody(request);
        const expected = createHmac('sha512', account.paystackKey).update(raw).digest('hex');
        if (!equal(request.headers['x-paystack-signature'], expected)) throw fail(401, 'Invalid signature.');
        const event = parse(raw);
        const reference = event.data?.reference;
        if (event.event !== 'charge.success' || typeof reference !== 'string' || !referencePattern.test(reference)) {
          return reply(response, 200, { received: true });
        }
        const order = await orders.byReference(merchant, reference);
        if (!order || order.paid_at) return reply(response, 200, { received: true });
        const payment = await account.call('verify/' + reference);
        const transactionId = String(payment.id ?? '');
        if (payment.domain !== 'test' || payment.status !== 'success' || payment.reference !== reference ||
            payment.currency !== 'GHS' || payment.amount !== order.amount || !/^\d{1,32}$/.test(transactionId)) {
          throw fail(409, 'Payment does not match the confirmed order.');
        }
        await orders.markPaid(merchant, reference, transactionId);
        return reply(response, 200, { received: true });
      }

      if (!equal(request.headers.authorization, 'Bearer ' + account.internalToken)) throw fail(401, 'Unauthorized.');

      if (request.method === 'GET' && action === 'orders' && id && orderIdPattern.test(id)) {
        const order = await orders.get(merchant, id);
        if (!order) throw fail(404, 'Order not found.');
        return reply(response, 200, {
          mode: 'test', orderId: id, reference: order.reference, amount: order.amount, currency: 'GHS',
          state: order.paid_at ? 'paid' : 'pending',
        });
      }

      if (request.method === 'POST' && action === 'checkout' && !id) {
        const { orderId, amount, email } = parse(await readBody(request));
        if (typeof orderId !== 'string' || !orderIdPattern.test(orderId) ||
            !Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000 ||
            typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw fail(400, 'Provide a confirmed order ID, amount in pesewas, and valid email.');
        }
        const reference = 'test-' + merchant + '-' + randomUUID().replaceAll('-', '');
        const order = await orders.reserve(merchant, orderId, reference, amount);
        if (order.amount !== amount || order.paid_at) throw fail(409, 'Order total changed or payment already recorded.');
        let url = order.checkout_url;
        if (!url) {
          const checkout = await account.call('initialize', {
            amount, currency: 'GHS', reference: order.reference, email, channels: ['card', 'mobile_money'],
          });
          let target;
          try { target = new URL(checkout.authorization_url); } catch { throw fail(502, 'Invalid checkout response.'); }
          if (target.origin !== 'https://checkout.paystack.com' || target.username || target.password ||
              target.href.length > 255 || checkout.reference !== order.reference) throw fail(502, 'Invalid checkout response.');
          url = target.href;
          await orders.saveUrl(merchant, order.reference, url);
        }
        return reply(response, 200, { mode: 'test', reference: order.reference, checkoutUrl: url });
      }
      throw fail(404, 'Not found.');
    } catch (error) {
      if (!error.status) console.error('Payment test request failed.');
      if (!response.writableEnded) reply(response, error.status || 500, { error: error.status ? error.message : 'Request failed.' });
    }
  };
}

export async function startServer() {
  const accounts = Object.fromEntries(businesses.map(merchant => {
    const { [merchant.toUpperCase() + '_PAYSTACK_TEST_KEY']: paystackKey, [merchant.toUpperCase() + '_PAYMENT_TOKEN']: internalToken } = process.env;
    if (!/^sk_test_[a-z0-9]+$/i.test(paystackKey || '') || !/^[a-f0-9]{64}$/i.test(internalToken || '')) {
      throw Error('Missing test-only credentials.');
    }
    return [merchant, { paystackKey, internalToken, call: provider(paystackKey) }];
  }));
  if (accounts.dek450.internalToken === accounts.pkgreen.internalToken ||
      accounts.dek450.paystackKey === accounts.pkgreen.paystackKey) throw Error('Each merchant needs separate credentials.');
  const { createPool } = await import('mysql2/promise');
  if (!process.env.PAYMENT_DATABASE_URL) throw Error('Missing database configuration.');
  const pool = createPool(process.env.PAYMENT_DATABASE_URL);
  try {
    await pool.query('SELECT 1 FROM checkout_test_orders LIMIT 1');
  } catch (error) {
    await pool.end();
    throw error;
  }
  const first = async (sql, args) => (await pool.execute(sql, args))[0][0];
  const get = (merchant, id) => first('SELECT * FROM checkout_test_orders WHERE merchant = ? AND order_id = ?', [merchant, id]);
  const orders = {
    get,
    byReference: (merchant, reference) => first('SELECT * FROM checkout_test_orders WHERE merchant = ? AND reference = ?', [merchant, reference]),
    async reserve(merchant, id, reference, amount) {
      await pool.execute('INSERT INTO checkout_test_orders (merchant, order_id, reference, amount) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE order_id = order_id', [merchant, id, reference, amount]);
      return get(merchant, id);
    },
    saveUrl: (merchant, reference, url) => pool.execute('UPDATE checkout_test_orders SET checkout_url = ? WHERE merchant = ? AND reference = ?', [url, merchant, reference]),
    markPaid: (merchant, reference, transactionId) => pool.execute('UPDATE checkout_test_orders SET paid_at = CURRENT_TIMESTAMP, transaction_id = ? WHERE merchant = ? AND reference = ? AND paid_at IS NULL', [transactionId, merchant, reference]),
  };
  const server = createServer(handler({ accounts, orders }));
  server.listen(process.env.PORT || 3000);
  return server;
}

