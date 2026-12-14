import { createHmac, timingSafeEqual } from 'node:crypto';
import { secrets } from '@appdeploy/sdk';

export const paymentSecrets = {
  paystack: 'DEK450_PAYSTACK_SECRET',
  walletNumber: 'DEK450_WALLET_NUMBER',
  walletName: 'DEK450_WALLET_NAME',
} as const;

export async function configuredSecret(name: string) {
  if (!(await secrets.listSecretNames()).includes(name)) return '';
  return (await secrets.readSecret(name)).trim();
}

export async function paymentOptions() {
  const [key, number, name] = await Promise.all(Object.values(paymentSecrets).map(configuredSecret));
  return {
    paystack: /^sk_live_[a-z0-9]+$/i.test(key),
    wallet: /^(?:\+233|0)\d{9}$/.test(number) && name.length > 0 && name.length <= 100 ? { number, name } : null,
  };
}

async function provider(path: string, data?: Record<string, unknown>) {
  const key = await configuredSecret(paymentSecrets.paystack);
  if (!/^sk_live_[a-z0-9]+$/i.test(key)) throw new Error('Payments are unavailable');
  const response = await fetch('https://api.paystack.co/transaction/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(7000), redirect: 'error',
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok || result.status !== true || !result.data) throw new Error('Provider could not confirm payment');
  return result.data;
}

export const providerReference = (id: string) => 'dek450-' + id;

export async function openMobileMoney(id: string, email: string, total: number) {
  const result = await provider('initialize', {
    email, amount: total, currency: 'GHS', reference: providerReference(id),
    callback_url: 'https://dek450pharm.com/shop/?order=' + id,
    channels: ['mobile_money'],
  });
  const url = new URL(result.authorization_url);
  if (url.origin !== 'https://checkout.paystack.com' || result.reference !== providerReference(id))
    throw new Error('Unexpected payment response');
  return url.href;
}

export async function verifiedMobileMoney(id: string, total: number) {
  const result = await provider('verify/' + providerReference(id));
  return result.status === 'success' && result.reference === providerReference(id) &&
    result.currency === 'GHS' && result.amount === total && result.channel === 'mobile_money';
}

export async function signedPaymentReference(event: { body?: unknown; isBase64Encoded?: boolean; headers?: Record<string, unknown> }) {
  const signature = event.headers?.['x-paystack-signature'] ?? event.headers?.['X-Paystack-Signature'];
  if (typeof signature !== 'string' || !/^[0-9a-f]{128}$/i.test(signature) || typeof event.body !== 'string') return null;
  const key = await configuredSecret(paymentSecrets.paystack);
  if (!/^sk_live_[a-z0-9]+$/i.test(key)) return null;
  const body = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
  const expected = createHmac('sha512', key).update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null;
  const payload = JSON.parse(body.toString('utf8'));
  return { reference: payload.event === 'charge.success' && typeof payload.data?.reference === 'string'
    ? payload.data.reference : null };
}
