/** What a payment's stored `data` holds, and the proof that a Stripe payment is the one it describes. */
import { MedusaError } from '@medusajs/framework/utils';
import type { PaymentSessionDTO } from '@medusajs/framework/types';
import { PROVIDER_ID, type ChefPaymentSettings } from './config';
import { toMinor } from './money';
import type { Intent, StripeRefund } from './stripe-api';

export type RefundRecord = { id: string; operation: string | null; amount: number; status: StripeRefund['status'] };
/** Amounts are in minor units. `status` is Stripe's, as last read: it is a record, not proof of what is true now. */
export type PaymentData = {
  id: string;
  status: Intent['status'];
  amount: number;
  currency: string;
  application_fee_amount: number;
  fee_basis: string;
  connected_account_id: string;
  store: string;
  session_id: string;
  refunds: RefundRecord[];
  /** Null once settled: Medusa merges stored data, so a key that is only left out would stay. */
  client_secret: string | null;
};

/** Names a refund made outside this app, in the Stripe Dashboard, when it is recorded here. */
export const EXTERNAL_REFUND = 'stripe:';
export const isLiveRefund = (status: StripeRefund['status']) => status !== 'failed' && status !== 'canceled';
export const refundRecord = (r: StripeRefund): RefundRecord => ({ id: r.id, operation: r.metadata?.chef_operation ?? null, amount: r.amount, status: r.status });

export function snapshot(settings: ChefPaymentSettings, pi: Intent, before?: PaymentData): PaymentData {
  const payable = !['succeeded', 'canceled', 'requires_capture'].includes(pi.status);
  return {
    id: pi.id, status: pi.status, amount: pi.amount, currency: pi.currency, application_fee_amount: pi.application_fee_amount ?? 0,
    fee_basis: pi.metadata.fee_basis, connected_account_id: settings.account, store: settings.store, session_id: pi.metadata.session_id,
    refunds: before?.refunds ?? [], client_secret: (payable && pi.client_secret) || null,
  };
}

/** Every field must be there and agree. A missing one is a mismatch: nothing falls back to a default account. */
export function assertOwned(settings: ChefPaymentSettings, pi: Intent, data: PaymentData): void {
  const same =
    data.id === pi.id && data.store === settings.store && data.connected_account_id === settings.account && pi.livemode === false &&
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
