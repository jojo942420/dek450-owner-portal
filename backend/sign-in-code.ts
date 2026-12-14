import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { configuredSecret } from './retail-payments';

export async function configuredSignInCode() {
  const code = await configuredSecret('DEK450_SIGN_IN_CODE');
  if (code && (code.length < 10 || code.length > 128))
    throw new Error('Sign-in code configuration is invalid');
  return code;
}

export function matchesSignInCode(expected: string, supplied: unknown) {
  if (typeof supplied !== 'string' || !expected || supplied.length > 128) return false;
  const hash = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(expected), hash(supplied.trim()));
}

export function signInCodeProof(code: string, token: string) {
  return createHmac('sha256', token).update(code).digest('hex');
}
