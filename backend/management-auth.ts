import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, type RouterContext } from '@appdeploy/sdk';

export const branchNames = { klagon: 'Klagon, Tema', tamale: 'Tamale' } as const;
export type Branch = keyof typeof branchNames;
export const isBranch = (value: unknown): value is Branch => value === 'klagon' || value === 'tamale';
export const accountsTable = 'pharmacy_branch_accounts';
export const accountKey = (email: string) => createHash('sha256').update(email).digest('hex');
export type Account = {
  id: string; email: string; name: string; branch: Branch; active: boolean;
  salt: string; passwordHash: string; version: number; temporary: boolean;
  sessionHash: string; sessionExpires: number; updatedAt: string;
};
export type Actor = { role: 'ceo'; name: string } | {
  role: 'branch'; id: string; name: string; branch: Branch; temporary: boolean; version: number; sessionHash: string;
};
const passwordHash = (password: string, salt: string) => pbkdf2Sync(password, salt, 600000, 32, 'sha256');
export function passwordFields(password: unknown) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256)
    throw new Error('Use a password with at least 12 characters.');
  const salt = randomBytes(24).toString('hex');
  return { salt, passwordHash: passwordHash(password, salt).toString('hex') };
}
export function samePassword(password: string, account: Account) {
  return timingSafeEqual(passwordHash(password, account.salt), Buffer.from(account.passwordHash, 'hex'));
}
export async function branchSignIn(email: string, password: string) {
  const id = accountKey(email);
  const [account] = await db.get<Account>(accountsTable, [id], { consistent: true });
  const supplied = passwordHash(password, account?.salt || 'unused-branch-password-check');
  const expected = Buffer.from(account?.passwordHash || '0'.repeat(64), 'hex');
  if (!timingSafeEqual(supplied, expected) || !account?.active) return null;
  const secret = randomBytes(32).toString('base64url');
  const [saved] = await db.tx.update(accountsTable, [{
    id, if: { active: true, version: account.version },
    record: { sessionHash: accountKey(secret), sessionExpires: Date.now() + 4 * 60 * 60 * 1000 },
  }], { patch: true });
  return saved ? id + '.' + secret : null;
}
export async function branchSession(ctx: RouterContext): Promise<Extract<Actor, { role: 'branch' }> | null> {
  const header = ctx.event?.headers?.authorization ?? ctx.event?.headers?.Authorization;
  const bodyToken = (ctx.body as { ownerSession?: unknown } | null)?.ownerSession;
  const value = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : bodyToken;
  const match = typeof value === 'string' ? /^([a-f0-9]{64})\.([a-zA-Z0-9_-]{43})$/.exec(value) : null;
  if (!match) return null;
  const [, id, secret] = match;
  const [account] = await db.get<Account>(accountsTable, [id], { consistent: true });
  if (!account?.active || account.sessionExpires <= Date.now() || account.sessionHash !== accountKey(secret)) return null;
  return { id, name: account.name, role: 'branch', branch: account.branch, temporary: account.temporary, version: account.version, sessionHash: account.sessionHash };
}
export async function revokeBranch(actor: Extract<Actor, { role: 'branch' }>) {
  await db.tx.update(accountsTable, [{ id: actor.id, if: { sessionHash: actor.sessionHash }, record: { sessionExpires: 0 } }], { patch: true });
}
