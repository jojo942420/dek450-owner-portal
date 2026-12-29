const base = 'https://owner-setup.dek450pharm.com/paystack-test';
const [action, merchant, orderId] = process.argv.slice(2);

async function run() {
  if (!['initialize', 'status'].includes(action) || !['dek450', 'pkgreen'].includes(merchant) ||
      !/^smoke-[a-zA-Z0-9-]{1,70}$/.test(orderId || '')) {
    throw Error('Usage: node smoke.mjs initialize|status dek450|pkgreen smoke-<run-id>');
  }
  const token = process.env[merchant.toUpperCase() + '_PAYMENT_TOKEN'];
  if (!/^[a-f0-9]{64}$/i.test(token || '')) {
    throw Error('The staging service token must be available in the server environment.');
  }
  async function request(path, body) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error('Staging returned HTTP ' + response.status + '.');
    const result = await response.json();
    if (result.mode !== 'test') throw Error('The response did not confirm Test Mode.');
    return result;
  }
  if (action === 'initialize') {
    const result = await request('/v1/' + merchant + '/checkout', {
      orderId, amount: 10000, email: 'sandbox@example.com',
    });
    const url = new URL(result.checkoutUrl);
    if (url.origin !== 'https://checkout.paystack.com' || url.username || url.password ||
        !new RegExp('^test-' + merchant + '-[a-f0-9]{32}$').test(result.reference)) {
      throw Error('Unexpected test checkout response.');
    }
    console.log(JSON.stringify({ orderId, reference: result.reference, checkoutUrl: url.href }));
    return;
  }
  const result = await request('/v1/' + merchant + '/orders/' + encodeURIComponent(orderId));
  if (result.orderId !== orderId || result.amount !== 10000 || result.currency !== 'GHS' ||
      !new RegExp('^test-' + merchant + '-[a-f0-9]{32}$').test(result.reference)) {
    throw Error('The returned ledger entry does not match the test order.');
  }
  console.log(JSON.stringify({ orderId, reference: result.reference, state: result.state }));
  if (result.state !== 'paid') process.exitCode = 2;
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
