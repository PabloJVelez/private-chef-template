/** A price change can reach Stripe before Medusa saves the new session. Keep its exact terms
 * on the collection before dispatch, with just a new reference on Stripe in the same write
 * as the amount. Never infer an approved price from provider metadata or a caller alone. */
import type { IPaymentModuleService, PaymentSessionDTO, UpdatePaymentSessionDTO } from '@medusajs/framework/types';
import { MedusaError } from '@medusajs/framework/utils';
import { fromMinor } from './money';
import type { Intent } from './stripe-api';
import type { PaymentData } from './record';

export type PriceService = Pick<IPaymentModuleService, 'listPaymentSessions' | 'listPayments' | 'retrievePaymentCollection' |
  'updatePaymentCollections' | 'updatePaymentSession'>;
type Price = { amount: number; fee: number; basis: string };
const key = (session: PaymentSessionDTO) => `chef_price_${session.id}`;
const receipt = (session: PaymentSessionDTO, ref: string, next: Price) => {
  const before = session.data as PaymentData;
  return JSON.stringify([
    ref, before.store, before.connected_account_id, session.payment_collection_id, session.id, before.id, before.currency,
    before.amount, before.application_fee_amount, before.fee_basis, next.amount, next.fee, next.basis,
  ]);
};

export function priceDiffers(data: PaymentData, pi: Intent) {
  return data.amount !== pi.amount || data.application_fee_amount !== (pi.application_fee_amount ?? 0) ||
    data.fee_basis !== pi.metadata.fee_basis;
}

export async function rememberPrice(service: PriceService, session: PaymentSessionDTO, next: Price) {
  const ref = crypto.randomUUID();
  const collection = await service.retrievePaymentCollection(session.payment_collection_id);
  const value = receipt(session, ref, next);
  const saved = await service.updatePaymentCollections(collection.id, {
    metadata: { ...collection.metadata, [key(session)]: value },
  });
  if (saved.metadata?.[key(session)] !== value) throw new MedusaError(MedusaError.Types.CONFLICT, 'The price change was not saved.');
  return ref;
}

export async function matchesPriceChange(service: PriceService, session: PaymentSessionDTO, pi: Intent) {
  const ref = pi.metadata.chef_price_change;
  if (!ref || session.authorized_at) return false;
  if (pi.status === 'succeeded' && pi.amount_received !== pi.amount) return false;
  if (pi.status === 'requires_capture' && pi.amount_capturable !== pi.amount) return false;
  const collection = await service.retrievePaymentCollection(session.payment_collection_id);
  const expected = receipt(session, ref, { amount: pi.amount, fee: pi.application_fee_amount ?? 0, basis: pi.metadata.fee_basis });
  return collection.metadata?.[key(session)] === expected;
}

/** Re-enter the public session update with a read-only request. The provider re-reads Stripe,
 * verifies the old session and the local receipt, and returns a snapshot without posting. */
export async function recoverPrice(service: PriceService, session: PaymentSessionDTO, pi: Intent) {
  const data = session.data as PaymentData;
  const ref = pi.metadata.chef_price_change;
  if (!ref || data?.id !== pi.id || session.id !== pi.metadata.session_id || !priceDiffers(data, pi)) return null;
  const context: UpdatePaymentSessionDTO['context'] & { chef_recover_price: string } = { chef_recover_price: ref };
  return service.updatePaymentSession({
    id: session.id, data: session.data, currency_code: pi.currency, amount: fromMinor(pi.amount, pi.currency),
    context,
  });
}
