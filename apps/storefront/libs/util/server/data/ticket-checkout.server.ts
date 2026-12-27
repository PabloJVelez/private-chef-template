/** The isolated ticket checkout (chef-core lib/ticket-checkout.ts): one booking's seats, and one guest's checkout. */
import { medusaFetch } from '../medusa-transport.server';

export type TicketOffer = {
  eventId: string; eventType: string; start: string; timeZone: string | null; currency: string;
  seats: { total: number; left: number }; unitCents: number; holdMinutes: number; receipts?: boolean; simulated: boolean; stripeMode?: 'test' | 'live';
  quotes: { seats: number; totalCents: number }[];
};
export type TicketCheckout = {
  id: string; eventId: string; ordered: boolean; reference: number | null; seats: number; totalCents: number; currency: string;
  eventType: string; start: string; timeZone: string | null; expiresAt: string | null; simulated: boolean; stripeMode?: 'test' | 'live';
  state: 'awaiting_payment' | 'payment_unavailable' | 'processing' | 'authorized' | 'paid' | 'partially_refunded' | 'refund_pending' | 'refunded' | 'cancelled' | 'released' | 'unresolved';
};
/** The store answered and refused: its message is for the guest. */
export class TicketCheckoutRefused extends Error {}

async function call<T>(context: unknown, path: string, body?: object): Promise<T | null> {
  const res = await medusaFetch(context, path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined);
  if (res.status === 404) return null;
  if (!res.ok) {
    const { message } = (await res.json().catch(() => ({}))) as { message?: string };
    if (res.status === 409) throw new TicketCheckoutRefused(message || 'These tickets cannot be bought right now.');
    throw new Error(`Ticket checkout failed (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

export type StripeHold = {
  publicKey: string; account: string; clientSecret: string; mode: 'test' | 'live';
  expiresAt: string; cartId: string; amount: number; currency: string;
};
export const prepareStripeHold = async (context: unknown, eventId: string, requestKey: string) =>
  (await call<{ stripe: StripeHold }>(context, '/store/ticket-checkouts/stripe-session', { eventId, requestKey }))?.stripe;

export const fetchTicketOffer = async (context: unknown, eventId: string) =>
  (await call<{ offer: TicketOffer }>(context, `/store/ticket-sales/${encodeURIComponent(eventId)}`))?.offer ?? null;
export const fetchTicketCheckout = async (context: unknown, eventId: string, requestKey: string) =>
  (await call<{ checkout: TicketCheckout }>(context, `/store/ticket-checkouts?${new URLSearchParams({ eventId, requestKey })}`))?.checkout ?? null;
export const startTicketCheckout = async (
  context: unknown,
  body: { eventId: string; seats: number; expectedTotalCents: number; email: string; requestKey: string },
) => (await call<{ checkout: TicketCheckout }>(context, '/store/ticket-checkouts', body))?.checkout ?? null;
export const checkTicketCheckout = async (context: unknown, id: string, action: 'check' | 'abandon') =>
  (await call<{ checkout: TicketCheckout }>(context, `/store/ticket-checkouts/${encodeURIComponent(id)}/${action}`, {}))?.checkout ?? null;
