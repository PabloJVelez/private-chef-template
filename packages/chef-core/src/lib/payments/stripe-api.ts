/**
 * The few Stripe calls the provider needs, with `fetch` (as the Resend provider does: no SDK in the Worker). Every
 * call names the store's connected account; there is no way to call without one.
 */
import { MedusaError } from '@medusajs/framework/utils';
import type { ChefPaymentSettings } from './config';

const API = 'https://api.stripe.com/v1';
const VERSION = '2024-06-20';
const TIMEOUT_MS = 10_000;
/** 100 per page. A longer history is an error, never a silent "not found". */
const MAX_PAGES = 50;

export type Intent = {
  id: string;
  status: 'requires_payment_method' | 'requires_confirmation' | 'requires_action' | 'processing' | 'requires_capture' | 'canceled' | 'succeeded';
  amount: number;
  amount_received: number;
  amount_capturable: number;
  application_fee_amount: number | null;
  currency: string;
  client_secret?: string;
  livemode: boolean;
  created: number;
  metadata: Record<string, string>;
};
export type StripeRefund = {
  id: string;
  status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
  amount: number;
  currency: string;
  payment_intent: string;
  metadata: Record<string, string> | null;
};

/** The request may or may not have taken effect. Only reading the payment again can tell. */
export class UnknownOutcome extends Error {}
/** Stripe answered, and refused. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`Stripe refused the request (${status}${code ? ` ${code}` : ''})`);
  }
}

function encode(value: unknown, key: string, out: URLSearchParams) {
  if (value === undefined || value === null) return;
  if (typeof value === 'object') for (const [k, v] of Object.entries(value)) encode(v, key ? `${key}[${k}]` : k, out);
  else out.append(key, String(value));
}

export class StripeApi {
  constructor(private readonly settings: ChefPaymentSettings) {}

  private async request<T>(method: 'GET' | 'POST', path: string, params: Record<string, unknown> = {}, key?: string): Promise<T> {
    const form = new URLSearchParams();
    encode(params, '', form);
    let res: Response;
    let body: any;
    try {
      res = await fetch(`${API}${path}${method === 'GET' && form.size ? `?${form}` : ''}`, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${this.settings.apiKey}`,
          'stripe-account': this.settings.account,
          'stripe-version': VERSION,
          ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          ...(key ? { 'idempotency-key': key } : {}),
        },
        ...(method === 'POST' ? { body: form.toString() } : {}),
      });
      body = await res.json();
    } catch {
      throw new UnknownOutcome('Stripe did not answer');
    }
    if (res.ok) return body as T;
    // Stripe's text can repeat what was sent: only its code is kept. The same key still running is a 409.
    const code = String(body?.error?.code ?? body?.error?.type ?? '').replace(/[^a-z_]/gi, '').slice(0, 60);
    if (res.status >= 500 || res.status === 409 || res.status === 429 || res.status < 400) throw new UnknownOutcome(`Stripe answered ${res.status}`);
    throw new Refused(res.status, code);
  }

  /** Scoped to the store and the operation: the same business step always sends the same key. */
  private key = (...parts: string[]) => {
    const key = ['chef', this.settings.store, ...parts].join(':');
    if (key.length > 255) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'The payment operation key is too long.');
    return key;
  };

  retrieve = (id: string) => this.request<Intent>('GET', `/payment_intents/${encodeURIComponent(id)}`);
  create = (operation: string, params: Record<string, unknown>) => this.request<Intent>('POST', '/payment_intents', params, this.key('create', operation));
  /** Sets values, so repeating it is harmless. A reused key would replay an old answer after A, B, A. */
  update = (id: string, params: Record<string, unknown>) => this.request<Intent>('POST', `/payment_intents/${encodeURIComponent(id)}`, params);
  capture = (id: string, amount: number) => this.request<Intent>('POST', `/payment_intents/${encodeURIComponent(id)}/capture`, { amount_to_capture: amount }, this.key('capture', id));
  cancel = (id: string) => this.request<Intent>('POST', `/payment_intents/${encodeURIComponent(id)}/cancel`, {}, this.key('cancel', id));
  refund = (id: string, operation: string, params: Record<string, unknown>) => this.request<StripeRefund>('POST', '/refunds', { payment_intent: id, ...params }, this.key('refund', id, operation));

  private async all<T extends { id: string }>(path: string, params: Record<string, unknown>): Promise<T[]> {
    const found: T[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.request<{ data: T[]; has_more: boolean }>('GET', path, { ...params, limit: 100, starting_after: found.at(-1)?.id });
      if (!Array.isArray(res.data)) throw new UnknownOutcome('Stripe sent an unreadable list');
      found.push(...res.data);
      if (!res.has_more) return found;
      if (!res.data.length) break;
    }
    throw new UnknownOutcome('The payment history could not be read to its end');
  }
  refunds = (id: string) => this.all<StripeRefund>('/refunds', { payment_intent: id });
  /** This store's payments only. The account may also hold payments made by other software. */
  // Keep conflicting modes visible to duplicate detection. Treating a damaged intent as absent could create another.
  intents = async () => (await this.all<Intent>('/payment_intents', {})).filter((pi) => pi.metadata?.chef_store === this.settings.store);
}
