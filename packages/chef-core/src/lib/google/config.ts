/**
 * The store's Google sign-in settings, set by the app as `projectConfig.chefGoogle` from server-only secrets. Absent:
 * Google cannot be connected. `null`: some settings are there but unusable; that stops Google only, never the store.
 */
export type ChefGoogleSettings = {
  /** Binds every sealed value to this store. */
  tenant: string;
  /** The API's own origin, from configuration: never from a request. */
  origin: string;
  clientId: string;
  clientSecret: string;
  /** Base64 AES-256 keys by ID. `current` seals new values; the others only open older ones. */
  tokenKeys: { current: string; keys: Record<string, string> };
};

type Container = { resolve: (key: string) => any };

export const googleSettings = (container: Container): ChefGoogleSettings | null =>
  container.resolve('configModule').projectConfig.chefGoogle ?? null;

export const CALLBACK_PATH = '/admin/google-calendar/callback';
export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly';
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
