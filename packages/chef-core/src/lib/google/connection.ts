/**
 * Connecting, using and disconnecting the chef's Google Calendar (Phase 5.1B).
 *
 * - Every command names the connection generation (and, when it changes the checks setting, the setting revision) the
 *   chef saw. One lock covers the commands that touch both modules, so both are verified before either is written and
 *   nothing is replaced in between. No Google request is made while that lock, or any transaction, is held.
 * - Not workflows: a run's input and output are journaled in the store, and these carry sign-in codes.
 */
import type { ILockingModule } from '@medusajs/framework/types';
import { MedusaError, Modules } from '@medusajs/framework/utils';
import type AvailabilityModuleService from '../../modules/availability/service';
import { GOOGLE_CALENDAR_CONNECTION_MODULE } from '../../modules/google-calendar-connection';
import type GoogleCalendarConnectionModuleService from '../../modules/google-calendar-connection/service';
import type { GoogleCalendarConnection } from '../../modules/google-calendar-connection/service';
import { CALLBACK_PATH, GOOGLE_AUTHORIZE_URL, GOOGLE_SCOPE, googleSettings, type ChefGoogleSettings } from './config';
import { keyIdOf, open, randomToken, seal, sha256 } from './crypto';
import { exchangeCode, GoogleTokenError, refreshTokens } from './provider';

type Container = { resolve: (key: string) => any };
const connections = (container: Container) => container.resolve(GOOGLE_CALENDAR_CONNECTION_MODULE) as GoogleCalendarConnectionModuleService;
const availability = (container: Container) => container.resolve('availability') as AvailabilityModuleService;
const locked = <T>(container: Container, key: string, job: () => Promise<T>, timeout = 5) =>
  (container.resolve(Modules.LOCKING) as ILockingModule).execute(key, job, { timeout });
const COMMANDS = 'chef-google-connection';
const REFRESH = 'chef-google-refresh';

const ATTEMPT_MS = 10 * 60_000;
/** Not used in its last minute, so it does not expire between two pages. */
const EXPIRY_MARGIN_MS = 60_000;
const REFRESH_TIMEOUT_MS = 5_000;

const connectionAt = (column: 'access_token_enc' | 'refresh_token_enc', generation: string) => ({ table: 'chef_google_connection', column, row: generation });
const verifierAt = (id: string) => ({ table: 'chef_google_oauth_state', column: 'code_verifier_enc', row: id });
const redirectUri = (settings: ChefGoogleSettings) => settings.origin + CALLBACK_PATH;

const conflict = (message: string) => new MedusaError(MedusaError.Types.CONFLICT, message);
export const GOOGLE_CHANGED = 'The Google Calendar connection or its settings changed in another window. Nothing was changed here. Review the current status and try again.';
export const GOOGLE_NOT_SET_UP = 'Google Calendar is not set up for this store yet.';
const refuse = (message: string) => new MedusaError(MedusaError.Types.NOT_ALLOWED, message);

export type GoogleStatus = {
  /** Whether this store can sign in with Google and open what it stored. */
  available: boolean;
  mode: 'required' | 'internal_only';
  /** Names the setting and the connection for the next command. Neither is a secret. */
  revision: string | null;
  generation: string;
  connection: null | { status: 'active' | 'needs_attention'; reason: 'setup' | 'restored' | 'reconnect' | null };
};

/** From this store only: no Google request, and never the account, calendar or credentials. */
export async function googleStatus(container: Container): Promise<GoogleStatus> {
  const [setting, current] = await Promise.all([availability(container).readGoogleMode(), connections(container).readConnection()]);
  const settings = googleSettings(container);
  const usable = !!settings && [current.accessTokenEnc, current.refreshTokenEnc].every((v) => !v || Object.keys(settings.tokenKeys.keys).includes(keyIdOf(v)));
  const connected = current.status === 'active' || current.status === 'needs_attention';
  return {
    available: !!settings,
    mode: setting?.mode ?? 'internal_only',
    revision: setting?.revision ?? null,
    generation: current.generation,
    connection: !connected ? null
      : current.status === 'active' && usable ? { status: 'active', reason: null }
      : { status: 'needs_attention', reason: current.status === 'active' ? 'setup' : current.reason === 'restored' ? 'restored' : 'reconnect' },
  };
}

/** Starts a sign-in (or a reconnect) and returns Google's page for it. */
export async function startGoogleSignIn(container: Container, input: { adminId: string; expectedGeneration: string }) {
  const settings = googleSettings(container);
  if (!settings) throw refuse(GOOGLE_NOT_SET_UP);
  const [id, state, verifier] = [`goauth_${randomToken(16)}`, randomToken(), randomToken(48)];
  const [stateHash, challenge, codeVerifierEnc] = await Promise.all([sha256(state), sha256(verifier), seal(settings, verifierAt(id), verifier)]);
  const saved = await connections(container).beginAuthorization({
    id, stateHash, adminId: input.adminId, origin: settings.origin, expectedGeneration: input.expectedGeneration, codeVerifierEnc,
    expiresAt: new Date(Date.now() + ATTEMPT_MS).toISOString(),
  });
  if (!saved) throw conflict(GOOGLE_CHANGED);
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: settings.clientId, redirect_uri: redirectUri(settings), response_type: 'code', scope: GOOGLE_SCOPE,
    access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

/** What Settings says after Google sends the chef back. A word, never a detail. */
export type SignInResult = 'connected' | 'denied' | 'expired' | 'changed' | 'access' | 'failed' | 'unavailable';

/**
 * Google's redirect back. The attempt is used up before the code is exchanged, so a repeated or late callback can
 * neither exchange a code twice nor replace a newer connection. A failure leaves an existing connection as it was.
 */
export async function finishGoogleSignIn(
  container: Container,
  input: { adminId: string; state?: unknown; code?: unknown; error?: unknown },
): Promise<SignInResult> {
  const settings = googleSettings(container);
  if (!settings) return 'unavailable';
  if (typeof input.state !== 'string' || !input.state || input.state.length > 200) return 'expired';
  const service = connections(container);
  const attempt = await service.consumeAuthorization({ stateHash: await sha256(input.state), adminId: input.adminId, origin: settings.origin });
  if (!attempt) return 'expired';
  if (input.error !== undefined || typeof input.code !== 'string' || !input.code) {
    await service.endAuthorization(attempt.id);
    return input.error === 'access_denied' ? 'denied' : 'failed';
  }
  let sealed: { generation: string; accessTokenEnc: string; accessTokenExpiresAt: string; refreshTokenEnc: string };
  try {
    const verifier = await open(settings, verifierAt(attempt.id), attempt.codeVerifierEnc);
    const tokens = await exchangeCode(settings, { code: input.code, verifier, redirectUri: redirectUri(settings) });
    const generation = crypto.randomUUID();
    const [accessTokenEnc, refreshTokenEnc] = await Promise.all([
      seal(settings, connectionAt('access_token_enc', generation), tokens.accessToken),
      seal(settings, connectionAt('refresh_token_enc', generation), tokens.refreshToken),
    ]);
    sealed = { generation, accessTokenEnc, refreshTokenEnc, accessTokenExpiresAt: tokens.expiresAt };
  } catch (error) {
    await service.endAuthorization(attempt.id);
    return error instanceof GoogleTokenError && error.reason === 'missing_access' ? 'access' : 'failed';
  }
  return locked(container, COMMANDS, async () => {
    // The exchange or the wait for this lock may have outlasted the attempt.
    // Stop before even normalizing the schedule of a legacy store.
    if (!(Date.parse(attempt.expiresAt) > Date.now())) {
      await service.endAuthorization(attempt.id);
      return 'expired';
    }
    const current = await service.readConnection();
    // Connecting never turns checks on: a store left at `required` without a connection (no checks) starts with them off.
    if (current.generation === attempt.expectedGeneration && (current.status === 'none' || current.status === 'disconnected')) {
      const setting = await availability(container).readGoogleMode();
      if (setting?.mode === 'required' && !(await availability(container).setGoogleMode({ mode: 'internal_only', expectedRevision: setting.revision }))) {
        await service.endAuthorization(attempt.id);
        return 'changed';
      }
    }
    return (await service.storeConnection({ attemptId: attempt.id, adminId: input.adminId, scope: GOOGLE_SCOPE, ...sealed })) ? 'connected' : 'changed';
  });
}

/** Turns calendar checks on or off, for exactly the setting and connection the chef saw. */
export async function setGoogleChecks(container: Container, input: { enabled: boolean; expectedGeneration: string; expectedRevision: string }) {
  await locked(container, COMMANDS, async () => {
    const current = await connections(container).readConnection();
    if (current.generation !== input.expectedGeneration) throw conflict(GOOGLE_CHANGED);
    if (input.enabled && current.status !== 'active') throw refuse('Connect Google Calendar before turning on calendar checks.');
    const saved = await availability(container).setGoogleMode({ mode: input.enabled ? 'required' : 'internal_only', expectedRevision: input.expectedRevision });
    if (!saved) throw conflict(GOOGLE_CHANGED);
  });
}

/**
 * Checks off, then credentials and attempts erased. Stopped in between, the store is still connected with checks
 * visibly off. Refresh the status before confirming again. Other stores may share the grant at Google.
 */
export async function disconnectGoogle(container: Container, input: { expectedGeneration: string; expectedRevision: string | null }) {
  await locked(container, COMMANDS, async () => {
    const [current, setting] = await Promise.all([connections(container).readConnection(), availability(container).readGoogleMode()]);
    // Even with checks already off, this command erases credentials and every pending sign-in.
    if (current.generation !== input.expectedGeneration || (setting?.revision ?? null) !== input.expectedRevision ||
        (current.status !== 'active' && current.status !== 'needs_attention'))
      throw conflict(GOOGLE_CHANGED);
    if (setting?.mode === 'required' &&
        !(await availability(container).setGoogleMode({ mode: 'internal_only', expectedRevision: setting.revision })))
      throw conflict(GOOGLE_CHANGED);
    if (!(await connections(container).disconnectConnection({ expectedGeneration: input.expectedGeneration, generation: crypto.randomUUID() })))
      throw conflict(GOOGLE_CHANGED);
  });
}

/** How a calendar read gets its access token (lib/availability/google-busy.ts). */
export type GoogleAccess = {
  token(connection: GoogleCalendarConnection, leftMs: number): Promise<string>;
  /** Google refused this token: the next read refreshes instead of trying it again. */
  refused(connection: GoogleCalendarConnection, token: string): Promise<void>;
};

export function googleAccess(container: Container): GoogleAccess {
  const service = connections(container);
  const read = async (generation: string) => {
    const settings = googleSettings(container);
    if (!settings) throw new Error(GOOGLE_NOT_SET_UP);
    const current = await service.readConnection();
    if (current.generation !== generation || current.status !== 'active') throw new Error('The Google connection changed.');
    const cached = current.accessTokenEnc && (current.accessTokenExpiresAt ?? 0) > Date.now() + EXPIRY_MARGIN_MS
      ? await open(settings, connectionAt('access_token_enc', generation), current.accessTokenEnc) : null;
    return { settings, current, cached };
  };
  return {
    async token(connection, leftMs) {
      const deadline = Date.now() + leftMs;
      const generation = connection.version ?? '';
      const first = await read(generation);
      if (first.cached) return first.cached;
      // One refresh at a time: whoever waited finds the new token.
      return locked(container, REFRESH, async () => {
        const { settings, current, cached } = await read(generation);
        if (cached) return cached;
        const left = deadline - Date.now();
        if (!current.refreshTokenEnc || left <= 0) throw new Error('No Google token in time.');
        const refreshToken = await open(settings, connectionAt('refresh_token_enc', generation), current.refreshTokenEnc);
        let tokens;
        try {
          tokens = await refreshTokens(settings, refreshToken, Math.min(REFRESH_TIMEOUT_MS, left));
        } catch (error) {
          if (error instanceof GoogleTokenError && error.reason === 'rejected') await service.markNeedsAttention({ generation, reason: 'refresh_rejected' });
          throw error;
        }
        const [accessTokenEnc, refreshTokenEnc] = await Promise.all([
          seal(settings, connectionAt('access_token_enc', generation), tokens.accessToken),
          tokens.refreshToken ? seal(settings, connectionAt('refresh_token_enc', generation), tokens.refreshToken) : null,
        ]);
        // Disconnected or reconnected meanwhile: this token belongs to a connection that is gone.
        if (!(await service.saveRefresh({ generation, accessTokenEnc, refreshTokenEnc, accessTokenExpiresAt: tokens.expiresAt })))
          throw new Error('The Google connection changed.');
        return tokens.accessToken;
      }, Math.max(1, Math.ceil(leftMs / 1000)));
    },
    async refused(connection, token) {
      const generation = connection.version ?? '';
      const { current, cached } = await read(generation);
      if (cached === token && current.accessTokenEnc) await service.dropAccessToken({ generation, accessTokenEnc: current.accessTokenEnc });
    },
  };
}

/** Operator, before a store restored from an earlier copy is opened again (see invalidateAfterRestore). */
export async function reconcileRestoredGoogle(container: Container) {
  return locked(container, COMMANDS, async () => {
    const setting = await availability(container).readGoogleMode();
    const { status, attemptsRemoved } = await connections(container).invalidateAfterRestore(crypto.randomUUID(), setting?.mode === 'required');
    return { connection: status, attemptsRemoved, checks: setting?.mode ?? 'internal_only' };
  });
}

/** Operator: which keys stored values still need and, with `apply`, seals them all with the current key. */
export async function rotateGoogleKeys(container: Container, apply: boolean) {
  const settings = googleSettings(container);
  if (!settings) throw refuse(GOOGLE_NOT_SET_UP);
  const service = connections(container);
  let resealed = 0;
  if (apply) {
    for (const item of await service.listSealed()) {
      if (keyIdOf(item.value) === settings.tokenKeys.current) continue;
      const at = { table: item.table, column: item.column, row: item.row };
      // A value that cannot be opened is left in place, and its key stays listed below.
      const plain = await open(settings, at, item.value).catch(() => null);
      if (plain !== null && (await service.replaceSealed({ ...item, next: await seal(settings, at, plain) }))) resealed++;
    }
  }
  const keysInUse = [...new Set((await service.listSealed()).map((item) => keyIdOf(item.value)))].sort();
  return { currentKey: settings.tokenKeys.current, keysInUse, resealed };
}
