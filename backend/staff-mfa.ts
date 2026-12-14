import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { configuredSecret } from './retail-payments';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes: Buffer) {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, '0')).join('');
  return Array.from({ length: Math.ceil(bits.length / 5) }, (_, i) =>
    alphabet[parseInt(bits.slice(i * 5, i * 5 + 5).padEnd(5, '0'), 2)]).join('');
}

export function totpStep(seed: string, code: unknown, last = -1, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code) || !/^[A-Z2-7]{32,64}$/.test(seed)) return null;
  const bits = [...seed].map(letter => alphabet.indexOf(letter).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(Array.from({ length: Math.floor(bits.length / 8) }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2)));
  const period = Math.floor(now / 30000);
  for (const step of [period, period - 1, period + 1]) {
    if (step <= last || step < 0) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const mac = createHmac('sha1', key).update(counter).digest();
    const offset = mac.at(-1)! & 15;
    const digits = String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
    if (timingSafeEqual(Buffer.from(digits), Buffer.from(code))) return step;
  }
  return null;
}

export const enrollmentEnabled = async () => Boolean(await configuredSecret('DEK450_STAFF_MFA_KEY'));

async function encryptionKey() {
  const key = await configuredSecret('DEK450_STAFF_MFA_KEY');
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('Staff MFA setup required');
  return Buffer.from(key, 'hex');
}

export async function newAuthenticator() {
  const seed = base32(randomBytes(20));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', await encryptionKey(), iv);
  const value = Buffer.concat([cipher.update(seed, 'ascii'), cipher.final()]);
  return { seed, encrypted: Buffer.concat([iv, cipher.getAuthTag(), value]).toString('base64url') };
}

export async function readAuthenticator(value: string) {
  const bytes = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', await encryptionKey(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('ascii');
}
