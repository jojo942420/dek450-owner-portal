import { createHash, randomBytes, timingSafeEqual, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import {
  db,
  error,
  json,
  router,
  secrets,
  type RouterContext,
} from '@appdeploy/sdk';
import { dashboardMarkup } from './dashboard';
import { assistantRoutes } from './assistant';
import { branchSession, branchSignIn, revokeBranch, type Actor } from './management-auth';
import { configuredSecret } from './retail-payments';
import { configuredSignInCode, matchesSignInCode, signInCodeProof } from './sign-in-code';
import { totpStep } from './staff-mfa';
import { createCatalogue, managementRoutes } from './management';

const OWNER = 'pkgreensupply@gmail.com';
const SESSION_TABLE = 'owner_sessions';
const ATTEMPT_TABLE = 'owner_signin_limits';
const SESSION_ID = 'active_owner';
const LIFETIME = 4 * 60 * 60 * 1000;
const LIMIT_WINDOW = 15 * 60 * 1000;
const derive = promisify(pbkdf2);
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const label = () => 'The sign-in service is temporarily unavailable.';

type Session = { tokenHash: string; expiresAt: number; mfaStep?: number; signInCodeProof?: string | null };
type Attempt = { since: number; count: number };

async function takeAttempt(key: string, limit: number) {
  for (let turn = 0; turn < 4; turn++) {
    const now = Date.now();
    const [prior] = await db.get<Attempt>(ATTEMPT_TABLE, [key], {
      consistent: true,
    });
    if (!prior) {
      const [added] = await db.tx.add(ATTEMPT_TABLE, [
        { id: key, since: now, count: 1 },
      ]);
      if (added) return true;
      continue;
    }
    const ended = now >= prior.since + LIMIT_WINDOW;
    if (!ended && prior.count >= limit) return false;
    const [updated] = await db.tx.update(
      ATTEMPT_TABLE,
      [
        {
          id: key,
          if: { since: prior.since, count: prior.count },
          record: {
            since: ended ? now : prior.since,
            count: ended ? 1 : prior.count + 1,
          },
        },
      ],
      { patch: true }
    );
    if (updated) return true;
  }
  throw new Error('Attempt limiter unavailable');
}

function privateJson(payload: unknown) {
  const reply = json(payload);
  return {
    ...reply,
    headers: {
      ...reply.headers,
      'Cache-Control': 'no-store, private',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  };
}

async function authorized(ctx: RouterContext) {
  const headers = ctx.event?.headers ?? {};
  const embedded = (ctx.body as { ownerSession?: unknown } | null)?.ownerSession;
  const value = headers.authorization ?? headers.Authorization ?? (typeof embedded === 'string' ? 'Bearer ' + embedded : '');
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(value)?.[1];
  if (!token) return null;
  const hash = digest(token);
  const [saved] = await db.get<Session>(SESSION_TABLE, [SESSION_ID], {
    consistent: true,
  });
  if (!saved || saved.expiresAt <= Date.now() || saved.tokenHash !== hash)
    return null;
  const code = await configuredSignInCode();
  if (code && saved.signInCodeProof !== signInCodeProof(code, token)) return null;
  return hash;
}

async function storefrontFile(name: 'catalog.json' | 'availability.json') {
  const response = await fetch(
    'https://raw.githubusercontent.com/jojo942420/wellroot-pharmacy-site/main/shop/' +
      name,
    { signal: AbortSignal.timeout(5000), redirect: 'error' }
  );
  if (!response.ok) throw new Error('Catalogue read failed');
  return response.json();
}

async function identify(ctx: RouterContext): Promise<Actor | null> {
  if (await authorized(ctx)) return { name: 'CEO', role: 'ceo' };
  return branchSession(ctx);
}

const catalogue = createCatalogue(storefrontFile);
export const handler = router({
  ...managementRoutes(identify, storefrontFile, OWNER, takeAttempt, catalogue),
  ...assistantRoutes(authorized, takeAttempt, catalogue.assistantCatalogue),
  'GET /api/_healthcheck': [async () => json({ message: 'Success' })],
  'POST /api/owner/session': [
    async ctx => {
      const body = ctx.body as { email?: unknown; password?: unknown; branch?: unknown; code?: unknown } | null;
      const { email, password } = body ?? {};
      if (
        typeof email !== 'string' ||
        email.length > 254 ||
        typeof password !== 'string' ||
        password.length < 10 ||
        password.length > 256
      ) {
        return error('Email or password is incorrect.', 401);
      }
      try {
        const address = email.trim().toLowerCase();
        const isOwner = address === OWNER;
        const source =
          ctx.event?.requestContext?.http?.sourceIp ??
          ctx.event?.requestContext?.identity?.sourceIp;
        const fromClient = source
          ? await takeAttempt('ip_' + digest(String(source)), 8)
          : true;
        if (!fromClient) return error('Too many attempts. Try again in 15 minutes.', 429);
        if (!isOwner) {
          if (!(await takeAttempt('branch_' + digest(address), 10))) return error('Too many attempts. Try again in 15 minutes.', 429);
          const token = await branchSignIn(address, password, body?.branch, body?.code);
          return token ? privateJson({ token }) : error('Email or password is incorrect.', 401);
        }
        if (body?.branch && body.branch !== 'ceo') return error('Sign-in details are incorrect.', 401);
        if (!(await takeAttempt('owner_global', 24)))
          return error('Too many attempts. Try again in 15 minutes.', 429);
        const expected = await secrets.readSecret('DEK450_OWNER_PASSWORD');
        if (expected.length < 10 || expected.length > 256)
          return error(label(), 503);
        const salt = randomBytes(16);
        const [supplied, authorizedPassword] = await Promise.all([
          derive(password, salt, 600000, 32, 'sha256'),
          derive(expected, salt, 600000, 32, 'sha256'),
        ]);
        if (!timingSafeEqual(supplied, authorizedPassword))
          return error('Email or password is incorrect.', 401);
        const signInCode = await configuredSignInCode();
        if (signInCode && !matchesSignInCode(signInCode, body?.code)) return error('Sign-in details are incorrect.', 401);
        const ownerAuthenticator = signInCode ? '' : await configuredSecret('DEK450_OWNER_TOTP');
        const [prior] = await db.get<Session>(SESSION_TABLE, [SESSION_ID], { consistent: true });
        const step = ownerAuthenticator ? totpStep(ownerAuthenticator.toUpperCase(), body?.code, prior?.mfaStep) : null;
        if (ownerAuthenticator && step === null) return error('Sign-in details are incorrect.', 401);
        const token = randomBytes(32).toString('base64url');
        const [stored] = await db.tx.update(SESSION_TABLE, [
          {
            id: SESSION_ID,
            ...(ownerAuthenticator ? { if: { mfaStep: prior?.mfaStep } } : {}),
            record: {
              ...(step === null ? {} : { mfaStep: step }),
              signInCodeProof: signInCode ? signInCodeProof(signInCode, token) : null,
              tokenHash: digest(token),
              expiresAt: Date.now() + LIFETIME,
            },
          },
        ], { patch: Boolean(prior) });
        if (!stored) return error(label(), 503);
        return privateJson({ token });
      } catch (failure) {
        const code = typeof failure === 'object' && failure && 'code' in failure ? String(failure.code) : 'unknown';
        console.warn('Owner sign-in service failure: ' + (/^[a-zA-Z0-9_]{1,60}$/.test(code) ? code : 'unknown'));
        return error(label(), 503);
      }
    },
  ],
  'GET /api/owner/dashboard': [
    async ctx => {
      try {
        if (!(await authorized(ctx)))
          return error('Sign in to open the dashboard.', 401);
        const [items, published] = await Promise.all([
          storefrontFile('catalog.json'),
          storefrontFile('availability.json'),
        ]);
        if (
          !Array.isArray(items) ||
          !published ||
          Array.isArray(published) ||
          typeof published !== 'object'
        )
          throw new Error('Catalogue data unavailable');
        return privateJson({ markup: dashboardMarkup, items, published });
      } catch {
        return error(
          'The live catalogue could not be loaded. Try again shortly.',
          503
        );
      }
    },
  ],
  'DELETE /api/owner/session': [
    async ctx => {
      try {
        const branch = await branchSession(ctx);
        if (branch) await revokeBranch(branch);
        const tokenHash = await authorized(ctx);
        if (tokenHash)
          await db.tx.update(
            SESSION_TABLE,
            [
              {
                id: SESSION_ID,
                if: { tokenHash },
                record: { expiresAt: 0 },
              },
            ],
            { patch: true }
          );
        return privateJson({ signedOut: true });
      } catch {
        return error(label(), 503);
      }
    },
  ],
});
