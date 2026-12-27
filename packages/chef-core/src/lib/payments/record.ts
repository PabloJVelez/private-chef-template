/** What a payment's stored `data` holds, and the proof that a Stripe payment is the one it describes. */
import { MedusaError } from '@medusajs/framework/utils';
import type { PaymentSessionDTO } from '@medusajs/framework/types';
import { PROVIDER_ID, type ChefPaymentSettings } from './config';
import { toMinor } from './money';
import type { Intent, StripeRefund } from './stripe-api';

export type RefundRecord = { id: string; operation: string | null; amount: number; status: StripeRefund['status']; notice_off?: true };

/** Validate the stored fields used by sales and mail before deriving a status or a notice key. */
export function isRefundRecord(value: unknown): value is RefundRecord {
  const r = value as Partial<RefundRecord> | null;
  return typeof r?.id === 'string' && !!r.id && r.id !== 'receipt' &&
    typeof r.amount === 'number' && Number.isSafeInteger(r.amount) && r.amount > 0 &&
    typeof r.status === 'string' && ['succeeded', 'pending', 'requires_action', 'failed', 'canceled'].includes(r.status);
}

/** Amounts are in minor units. `status` is Stripe's, as last read: it is a record, not proof of what is true now. */
export type PaymentData = {
  id: string;
  status: Intent['status'];
  amount: number;
  currency: string;
  application_fee_amount: number;
  fee_basis: string;
  connected_account_id: string;
  stripe_mode?: 'test' | 'live';
  store: string;
  session_id: string;
  /** Recorded with the capture itself, even if there is no order or notification job yet. */
  receipt_off?: true;
  refunds: RefundRecord[];
  /** Null once settled: Medusa merges stored data, so a key that is only left out would stay. */
  client_secret: string | null;
};

/** Names a refund made outside this app, in the Stripe Dashboard, when it is recorded here. */
export const EXTERNAL_REFUND = 'stripe:';
export const isLiveRefund = (status: StripeRefund['status']) => status !== 'failed' && status !== 'canceled';
/** A pending refund is not news yet. Decide separately for each refund when it first succeeds. */
export function refundRecord(r: StripeRefund, settings: ChefPaymentSettings, before?: RefundRecord): RefundRecord {
  const suppress = before?.notice_off || (r.status === 'succeeded' && before?.status !== 'succeeded' && !settings.ticketReceipts);
  return { id: r.id, operation: r.metadata?.chef_operation ?? null, amount: r.amount, status: r.status, ...(suppress ? { notice_off: true } : {}) };
}

export function snapshot(settings: ChefPaymentSettings, pi: Intent, before?: PaymentData): PaymentData {
  const payable = !['succeeded', 'canceled', 'requires_capture'].includes(pi.status);
  // An authorization isn't a capture. Later reads (including refunds) must preserve the first decision.
  const capturedNow = pi.status === 'succeeded' && before?.status !== 'succeeded';
  const suppress = before?.receipt_off || (capturedNow && pi.metadata.chef_operation?.startsWith('ticket:') && !settings.ticketReceipts);
  return {
    id: pi.id, status: pi.status, amount: pi.amount, currency: pi.currency, application_fee_amount: pi.application_fee_amount ?? 0,
    ...(settings.mode ? { stripe_mode: settings.mode } : {}),
    fee_basis: pi.metadata.fee_basis, connected_account_id: settings.account, store: settings.store, session_id: pi.metadata.session_id,
    ...(suppress ? { receipt_off: true } : {}),
    refunds: before?.refunds ?? [], client_secret: (payable && pi.client_secret) || null,
  };
}

/** Every field must be there and agree. A missing one is a mismatch: nothing falls back to a default account. */
export function assertOwned(settings: ChefPaymentSettings, pi: Intent, data: PaymentData): void {
  const same =
    data.id === pi.id && data.store === settings.store && data.connected_account_id === settings.account && pi.livemode === (settings.mode === 'live') &&
    data.stripe_mode === settings.mode && pi.metadata?.chef_mode === settings.mode &&
    pi.metadata?.chef_store === settings.store && !!data.session_id && pi.metadata.session_id === data.session_id &&
    data.amount === pi.amount && data.currency === pi.currency && data.fee_basis === pi.metadata.fee_basis &&
    data.application_fee_amount === (pi.application_fee_amount ?? 0);
  if (!same) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'This payment does not match this store\'s Stripe record. Nothing was changed.');
}

/** An external session reference is a lookup hint, not permission to act on that session. */
export function assertSession(settings: ChefPaymentSettings, pi: Intent, session: PaymentSessionDTO): void {
  if (session.id !== pi.metadata.session_id || session.provider_id !== PROVIDER_ID ||
      session.payment_collection_id !== pi.metadata.chef_collection || session.currency_code !== pi.currency ||
      toMinor(session.amount, session.currency_code) !== pi.amount) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'This payment does not match its session.');
  }
  assertOwned(settings, pi, session.data as PaymentData);
}
