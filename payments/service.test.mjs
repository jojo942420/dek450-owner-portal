import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { handler } from './service.mjs';

test('isolates merchants and records only a matching test payment once', async t => {
  const records = new Map();
  let matchingAmount = 1;
  let writes = 0;
  const orders = {
    get: async (merchant, id) => records.get(merchant + '/' + id),
    reserve: async (merchant, id, reference, amount) => {
      const key = merchant + '/' + id;
      if (!records.has(key)) records.set(key, { merchant, reference, amount });
      return records.get(key);
    },
    byReference: async (merchant, reference) => [...records.values()].find(row => row.merchant === merchant && row.reference === reference),
    saveUrl: async (merchant, reference, url) => { (await orders.byReference(merchant, reference)).checkout_url = url; },
    markPaid: async (merchant, reference) => {
      const order = await orders.byReference(merchant, reference);
      if (order.paid_at) return;
      order.paid_at = true;
      writes++;
    },
  };
  const call = async (route, input) => input
    ? { reference: input.reference, authorization_url: 'https://checkout.paystack.com/example' }
    : { id: 1, reference: route.slice(7), domain: 'test', status: 'success', currency: 'GHS', amount: matchingAmount };
  const accounts = {
    dek450: { internalToken: 'dek450-test-token', paystackKey: 'local-signing-fixture', call },
    pkgreen: { internalToken: 'pkgreen-test-token', paystackKey: 'second-signing-fixture', call },
  };
  const server = createServer(handler({ orders, accounts }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/v1/';
  assert.deepEqual(await (await fetch('http://127.0.0.1:' + server.address().port + '/paystack-test/healthz')).json(), { mode: 'test' });
  const authenticated = { Authorization: 'Bearer ' + accounts.dek450.internalToken };
  assert.equal((await fetch(base + 'pkgreen/orders/A1', { headers: authenticated })).status, 401);
  const payload = { orderId: 'A1', amount: 2500, email: 'test@example.test' };
  const initialize = data => fetch(base + 'dek450/checkout', { method: 'POST', headers: authenticated, body: JSON.stringify(data) });
  const checkout = await (await initialize(payload)).json();
  assert.equal((await (await initialize(payload)).json()).reference, checkout.reference);
  assert.equal((await initialize({ ...payload, amount: 100 })).status, 409);

  const body = JSON.stringify({ event: 'charge.success', data: { reference: checkout.reference } });
  const post = (merchant, key) => fetch(base + merchant + '/webhook', {
    method: 'POST', body, headers: { 'x-paystack-signature': createHmac('sha512', key).update(body).digest('hex') },
  });
  assert.equal((await post('dek450', 'wrong')).status, 401);
  assert.equal((await post('pkgreen', accounts.pkgreen.paystackKey)).status, 200);
  assert.equal((await post('dek450', accounts.dek450.paystackKey)).status, 409);
  assert.equal(writes, 0);
  matchingAmount = 2500;
  assert.equal((await post('dek450', accounts.dek450.paystackKey)).status, 200);
  assert.equal((await post('dek450', accounts.dek450.paystackKey)).status, 200);
  assert.equal(writes, 1);
  assert.equal((await (await fetch(base + 'dek450/orders/A1', { headers: authenticated })).json()).state, 'paid');
});
