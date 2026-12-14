import { createHash, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { configuredSignInCode, matchesSignInCode, signInCodeProof } from './sign-in-code';
import { enrollmentEnabled, readAuthenticator, totpStep } from './staff-mfa';
import { db, type RouterContext } from '@appdeploy/sdk';

export const branchNames = { klagon: 'Klagon, Tema', tamale: 'Tamale' } as const;
export type Branch = keyof typeof branchNames;
export const isBranch = (value: unknown): value is Branch => value === 'klagon' || value === 'tamale';
export const accountsTable = 'pharmacy_branch_accounts';
export const accountKey = (email: string) => createHash('sha256').update(email).digest('hex');
export type Account = {
  id: string; email: string; name: string; branch: Branch; branches?: Branch[]; activeBranch?: Branch; active: boolean;
  authenticator?: string; pendingAuthenticator?: string; mfaStep?: number;
  salt: string; passwordHash: string; version: number; temporary: boolean;
  sessionHash: string; signInCodeProof?: string | null; sessionExpires: number; updatedAt: string;
};
export type Actor = { role: 'ceo'; name: string } | {
  role: 'branch'; id: string; name: string; branch: Branch; branches: Branch[]; temporary: boolean; sharedCode: boolean; version: number; sessionHash: string;
};
const derive = promisify(pbkdf2);
const passwordHash = (password: string, salt: string) => derive(password, salt, 600000, 32, 'sha256');
export const accountBranches = (account: Account) => account.branches?.length ? account.branches : [account.branch];
export async function passwordFields(password: unknown) {
  if (typeof password !== 'string' || password.length < 15 || password.length > 256)
    throw new Error('Use a password with at least 15 characters.');
  const salt = randomBytes(24).toString('hex');
  return { salt, passwordHash: (await passwordHash(password, salt)).toString('hex') };
}
export async function samePassword(password: string, account: Account) {
  return timingSafeEqual(await passwordHash(password, account.salt), Buffer.from(account.passwordHash, 'hex'));
}
export async function branchSignIn(email: string, password: string, selected: unknown, code: unknown) {
  const id = accountKey(email);
  const [account] = await db.get<Account>(accountsTable, [id], { consistent: true });
  const supplied = await passwordHash(password, account?.salt || 'unused-branch-password-check');
  const expected = Buffer.from(account?.passwordHash || '0'.repeat(64), 'hex');
  if (!timingSafeEqual(supplied, expected) || !account?.active || !isBranch(selected) || !accountBranches(account).includes(selected)) return null;
  const signInCode = await configuredSignInCode();
  if (signInCode && !matchesSignInCode(signInCode, code)) return null;
  const needsAuthenticator = !signInCode && !account.temporary && Boolean(account.authenticator);
  const step = needsAuthenticator ? totpStep(await readAuthenticator(account.authenticator!), code, account.mfaStep) : null;
  if (needsAuthenticator && step === null) return null;
  const secret = randomBytes(32).toString('base64url');
  const [saved] = await db.tx.update(accountsTable, [{
    id, if: { active: true, version: account.version, mfaStep: account.mfaStep },
    record: { activeBranch: selected, ...(step === null ? {} : { mfaStep: step }),
      signInCodeProof: signInCode ? signInCodeProof(signInCode, secret) : null,
      sessionHash: accountKey(secret), sessionExpires: Date.now() + 4 * 60 * 60 * 1000 },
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
  const branches = accountBranches(account);
  const branch = account.activeBranch ?? account.branch;
  if (!branches.includes(branch)) return null;
  const signInCode = await configuredSignInCode();
  if (signInCode && account.signInCodeProof !== signInCodeProof(signInCode, secret)) return null;
  const temporary = account.temporary || (!signInCode && !account.authenticator && await enrollmentEnabled());
  return { id, name: account.name, role: 'branch', branch, branches, temporary, sharedCode: Boolean(signInCode), version: account.version, sessionHash: account.sessionHash };
}
export async function revokeBranch(actor: Extract<Actor, { role: 'branch' }>) {
  await db.tx.update(accountsTable, [{ id: actor.id, if: { sessionHash: actor.sessionHash }, record: { sessionExpires: 0 } }], { patch: true });
}
