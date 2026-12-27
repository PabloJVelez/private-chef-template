/**
 * Sealing for stored Google credentials: AES-256-GCM through Web Crypto, a new nonce each time, bound to the store,
 * table, column, row and key, so a value moved anywhere else does not open.
 * Format: `v1.<key id>.<nonce>.<ciphertext>` (base64url).
 */
import type { ChefGoogleSettings } from './config';

export type SealedAt = { table: string; column: string; row: string };
type Keys = Pick<ChefGoogleSettings, 'tenant' | 'tokenKeys'>;

const utf8 = new TextEncoder();
const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64 = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function keyOf({ tokenKeys }: Keys, id: string) {
  const value = Object.prototype.hasOwnProperty.call(tokenKeys.keys, id) ? tokenKeys.keys[id] : undefined;
  if (!value) throw new Error('The key for this Google credential is not configured.');
  return crypto.subtle.importKey('raw', fromBase64(value), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
const context = ({ tenant }: Keys, at: SealedAt, keyId: string) =>
  utf8.encode(JSON.stringify(['chef-google', 'v1', tenant, at.table, at.column, at.row, keyId]));

export async function seal(keys: Keys, at: SealedAt, value: string) {
  const id = keys.tokenKeys.current;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(keys, at, id) }, await keyOf(keys, id), utf8.encode(value));
  return ['v1', id, toBase64Url(iv), toBase64Url(new Uint8Array(sealed))].join('.');
}

export async function open(keys: Keys, at: SealedAt, value: string) {
  const [version, id, iv, sealed, extra] = value.split('.');
  if (version !== 'v1' || !id || !iv || !sealed || extra !== undefined) throw new Error('Unknown Google credential format.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv), additionalData: context(keys, at, id) }, await keyOf(keys, id), fromBase64(sealed));
  return new TextDecoder().decode(plain);
}

/** The key a sealed value needs, without opening it. */
export const keyIdOf = (value: string) => value.split('.')[1] ?? '';

export const randomToken = (bytes = 32) => toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
export const sha256 = async (value: string) => toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(value))));
