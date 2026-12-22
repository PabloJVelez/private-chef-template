/** Stripe's webhook signature (`t=<seconds>,v1=<hex>`): an HMAC over the exact bytes that arrived. */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** How old a delivery may be when it arrives. Not checked again later: a queued event may be retried after it. */
export const TOLERANCE_S = 300;

export function validSignature(raw: unknown, header: unknown, secret: string, nowMs?: number): boolean {
  if (!secret || typeof header !== 'string' || !(typeof raw === 'string' || raw instanceof Uint8Array)) return false;
  const parts = header.split(',').map((part) => part.trim().split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1];
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (nowMs !== undefined && Math.abs(nowMs / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest();
  return parts.some(([key, value]) => {
    if (key !== 'v1' || !/^[0-9a-f]{64}$/i.test(value ?? '')) return false;
    return timingSafeEqual(Buffer.from(value, 'hex'), expected);
  });
}

export type StripeEvent = { id: string; type: string; account?: string; livemode: boolean; data: { object: Record<string, any> } };

/** The event in these bytes, or null. Only ever called on bytes whose signature was checked. */
export function parseEvent(raw: string | Uint8Array): StripeEvent | null {
  try {
    const event = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
    return typeof event?.id === 'string' && typeof event.type === 'string' && event.data?.object ? event : null;
  } catch {
    return null;
  }
}

/** The raw body as the event bus hands it back: a Buffer, or its JSON form after storage. */
export function rawBytes(raw: any): string | Uint8Array | null {
  if (raw?.type === 'Buffer' && Array.isArray(raw.data)) return Buffer.from(raw.data);
  return typeof raw === 'string' || raw instanceof Uint8Array ? raw : null;
}
