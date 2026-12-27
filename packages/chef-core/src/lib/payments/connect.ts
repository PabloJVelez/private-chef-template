import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Modules } from '@medusajs/framework/utils';
import { STRIPE_CONNECT_ACCOUNT_MODULE } from '../../modules/stripe-connect-account';
import type StripeConnectAccountService from '../../modules/stripe-connect-account/service';
import type { Container } from './config';

type Connect = {
  tenant: string; origin: string; apiKey: string; mode: 'test' | 'live'; clientId: string; pinned: string | null;
};
const settings = (scope: Container): Connect | null => scope.resolve('configModule').projectConfig.chefConnect ?? null;
const callback = '/admin/stripe-connect/oauth/callback';
const page = '/app/settings/stripe-connect';
const invalid = () => new Error('Stripe Connect setup could not be verified.');
const accountId = (value: unknown): value is string => typeof value === 'string' && /^acct_\w{4,}$/.test(value);

// Platform API calls only. Direct charges and refunds use StripeApi, never this client.
async function stripe(c: Connect, path: string, body?: Record<string, string>, idempotencyKey?: string) {
  const url = path === '/oauth/token' ? 'https://connect.stripe.com/oauth/token' : 'https://api.stripe.com/v1' + path;
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: {
      authorization: 'Bearer ' + c.apiKey, 'stripe-version': '2024-06-20',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: body ? new URLSearchParams(body).toString() : undefined,
  });
  if (!res.ok) throw invalid();
  return await res.json() as Record<string, unknown>;
}

function binding(scope: Container, c: Pick<Connect, 'mode'>) {
  const db = scope.resolve(STRIPE_CONNECT_ACCOUNT_MODULE) as StripeConnectAccountService;
  const id = 'connect-' + c.mode;
  const current = async () => (await db.listStripeRegistrations({ id }, { take: 1 }))[0];
  const lock = <T>(fn: () => Promise<T>): Promise<T> => scope.resolve(Modules.LOCKING).execute(id, fn);
  return { db, id, current, lock };
}

const stateHash = (c: Connect, admin: string, state: string) =>
  createHash('sha256').update(JSON.stringify([c.tenant, c.origin, c.mode, c.clientId, admin, state])).digest('hex');

async function register(scope: Container, c: Connect, attempt: string, account: string) {
  if (!accountId(account) || c.pinned) throw invalid();
  const { db, id, current, lock } = binding(scope, c);
  await lock(async () => {
    const row = await current();
    if (!row || row.attempt !== attempt || (row.account_id && row.account_id !== account)) throw invalid();
    await db.updateStripeRegistrations({ id, account_id: account, state_hash: null });
  });
}

/** A directly pinned account can be used without onboarding. An existing enrollment must agree even if setup is off. */
export async function matchesRegistration(scope: Container, mode: Connect['mode'], account: string) {
  const row = await binding(scope, { mode }).current();
  if (!row) return true;
  if (row.account_id) return row.account_id === account;
  return row.kind === 'standard' && new Date(row.expires_at).getTime() + 30000 <= Date.now();
}

export async function connectStatus(scope: Container) {
  const c = settings(scope);
  if (!c) return { enabled: false };
  const row = await binding(scope, c).current();
  if (row?.account_id && c.pinned && c.pinned !== row.account_id) throw invalid();
  const account = c.pinned || row?.account_id;
  const local = { enabled: true, mode: c.mode, pinned: Boolean(c.pinned), expressPending: row?.kind === 'express' && !account };
  if (!account) return local;
  if (!accountId(account)) throw invalid();
  const info = await stripe(c, '/accounts/' + account);
  if (info.id !== account || !['standard', 'express'].includes(String(info.type))) throw invalid();
  return { ...local, account, kind: info.type, charges: info.charges_enabled === true, payouts: info.payouts_enabled === true };
}

export async function startStandard(scope: Container, admin: string) {
  const c = settings(scope);
  if (!c || c.pinned || !admin) throw invalid();
  const { db, id, lock, current } = binding(scope, c);
  const state = randomBytes(32).toString('hex');
  await lock(async () => {
    const row = await current();
    if (row?.account_id || row?.kind === 'express') throw invalid();
    const data = { id, attempt: randomUUID(), kind: 'standard', state_hash: stateHash(c, admin, state), expires_at: new Date(Date.now() + 600000) };
    if (row) await db.updateStripeRegistrations(data);
    else await db.createStripeRegistrations(data);
  });
  const params = new URLSearchParams({ response_type: 'code', client_id: c.clientId, scope: 'read_write', redirect_uri: c.origin + callback, state });
  return { url: 'https://connect.stripe.com/oauth/authorize?' + params };
}

export async function finishStandard(scope: Container, admin: string, state: unknown, code: unknown) {
  const c = settings(scope);
  if (!admin || !c || c.pinned || typeof state !== 'string' || !/^[0-9a-f]{64}$/.test(state) ||
      typeof code !== 'string' || !code || code.length > 1024) throw invalid();
  const { db, id, current, lock } = binding(scope, c);
  const attempt = await lock(async () => {
    const row = await current();
    if (!row || row.kind !== 'standard' || row.account_id || row.state_hash !== stateHash(c, admin, state) ||
        !(new Date(row.expires_at).getTime() > Date.now())) throw invalid();
    await db.updateStripeRegistrations({ id, state_hash: null });
    return row.attempt;
  });
  // Consume before exchange; never journal a code, client secret or OAuth token.
  const grant = await stripe(c, '/oauth/token', { grant_type: 'authorization_code', code });
  if (grant.livemode !== (c.mode === 'live') || grant.scope !== 'read_write' || !accountId(grant.stripe_user_id)) throw invalid();
  const account = await stripe(c, '/accounts/' + grant.stripe_user_id);
  if (account.id !== grant.stripe_user_id || account.type !== 'standard') throw invalid();
  await register(scope, c, attempt, grant.stripe_user_id);
}

export async function expressLink(scope: Container) {
  const c = settings(scope);
  if (!c) throw invalid();
  const { db, id, current, lock } = binding(scope, c);
  const start = await lock(async () => {
    const row = await current();
    // An abandoned Standard flow can be replaced once its state and any in-flight exchange have expired.
    const expiredStandard = row?.kind === 'standard' && !row.account_id && new Date(row.expires_at).getTime() + 30000 <= Date.now();
    if (row && row.kind !== 'express' && !expiredStandard) throw invalid();
    if (row?.account_id && c.pinned && c.pinned !== row.account_id) throw invalid();
    const existing = c.pinned || row?.account_id;
    if (existing) return { existing, attempt: '' };
    // A lost answer reuses the exact same Stripe idempotency key; never retry after its safe lifetime.
    if (row && !expiredStandard && !(new Date(row.expires_at).getTime() > Date.now())) throw invalid();
    const attempt = expiredStandard ? randomUUID() : row?.attempt ?? randomUUID();
    const data = { id, kind: 'express', attempt, state_hash: null, expires_at: new Date(Date.now() + 23 * 3600000) };
    if (expiredStandard) await db.updateStripeRegistrations(data);
    else if (!row) await db.createStripeRegistrations(data);
    return { existing: null, attempt };
  });
  let account = start.existing;
  if (!account) {
    const created = await stripe(c, '/accounts', {
      type: 'express', country: 'US', 'capabilities[card_payments][requested]': 'true', 'capabilities[transfers][requested]': 'true',
    }, 'chef:connect:' + c.mode + ':' + start.attempt);
    if (!accountId(created.id) || created.type !== 'express') throw invalid();
    account = created.id;
    await register(scope, c, start.attempt, account);
  }
  if (!accountId(account)) throw invalid();
  const info = await stripe(c, '/accounts/' + account);
  if (info.type !== 'express' || info.id !== account) throw invalid();
  const link = await stripe(c, '/account_links', { account, type: 'account_onboarding', refresh_url: c.origin + page, return_url: c.origin + page });
  if (typeof link.url !== 'string' || new URL(link.url).origin !== 'https://connect.stripe.com') throw invalid();
  return { url: link.url };
}
