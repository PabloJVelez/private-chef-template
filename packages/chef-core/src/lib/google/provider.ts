/** Google's token endpoint. Errors carry our reason codes only: never a token, a code or Google's text. */
import { GOOGLE_SCOPE, GOOGLE_TOKEN_URL, type ChefGoogleSettings } from './config';

export class GoogleTokenError extends Error {
  constructor(readonly reason: 'rejected' | 'unavailable' | 'invalid_response' | 'missing_access') {
    super(`Google sign-in: ${reason}`);
  }
}

export type GoogleTokens = { accessToken: string; expiresAt: string; refreshToken: string | null; scope: string | null };

async function requestTokens(settings: ChefGoogleSettings, grant: Record<string, string>, timeoutMs: number): Promise<GoogleTokens> {
  let response: Response;
  let body: Record<string, unknown> | null;
  try {
    response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ client_id: settings.clientId, client_secret: settings.clientSecret, ...grant }).toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    throw new GoogleTokenError('unavailable');
  }
  // Only invalid_grant says the grant itself is finished; every other failure may pass.
  if (!response.ok) throw new GoogleTokenError(response.status === 400 && body?.error === 'invalid_grant' ? 'rejected' : 'unavailable');
  const { access_token: accessToken, expires_in: expiresIn, refresh_token: refreshToken, scope, token_type: type } = body ?? {};
  if (typeof accessToken !== 'string' || !accessToken || typeof expiresIn !== 'number' || !(expiresIn > 0) || expiresIn > 86_400 ||
      typeof type !== 'string' || type.toLowerCase() !== 'bearer' ||
      (refreshToken !== undefined && (typeof refreshToken !== 'string' || !refreshToken)) || (scope !== undefined && typeof scope !== 'string'))
    throw new GoogleTokenError('invalid_response');
  return {
    accessToken,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    refreshToken: (refreshToken as string | undefined) ?? null,
    scope: (scope as string | undefined) ?? null,
  };
}

/** Exactly the read-only scope we ask for, and nothing broader. */
const readOnly = (scope: string | null) => scope?.trim() === GOOGLE_SCOPE;

export async function exchangeCode(settings: ChefGoogleSettings, input: { code: string; verifier: string; redirectUri: string }) {
  const tokens = await requestTokens(settings, {
    grant_type: 'authorization_code', code: input.code, code_verifier: input.verifier, redirect_uri: input.redirectUri,
  }, 10_000);
  if (!tokens.refreshToken || !readOnly(tokens.scope)) throw new GoogleTokenError('missing_access');
  return { ...tokens, refreshToken: tokens.refreshToken };
}

export async function refreshTokens(settings: ChefGoogleSettings, refreshToken: string, timeoutMs: number) {
  const tokens = await requestTokens(settings, { grant_type: 'refresh_token', refresh_token: refreshToken }, timeoutMs);
  // Google may leave the scope out of a refresh; if it names one, it must still be ours.
  if (tokens.scope !== null && !readOnly(tokens.scope)) throw new GoogleTokenError('invalid_response');
  return tokens;
}
