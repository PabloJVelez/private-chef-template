import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { MathBN, Modules } from '@medusajs/framework/utils';
import { PROVIDER_ID, paymentSettings } from './config';
import { parseEvent, validSignature } from './signature';

/**
 * In front of Medusa's payment hook, which queues whatever arrives and answers 200. A delivery that is not signed is
 * refused before it is stored. The hook stays the only way in: a good delivery goes on to it unchanged.
 */
export function guardPaymentEvent(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const provider = String(req.params.provider);
  if ((provider.startsWith('pp_') ? provider : `pp_${provider}`) !== PROVIDER_ID) return next();
  const settings = paymentSettings(req.scope);
  const raw = (req as { rawBody?: unknown }).rawBody as Uint8Array;
  if (!settings || !validSignature(raw, req.headers['stripe-signature'], settings.webhookSecret, Date.now())) {
    res.status(400).json({ type: 'invalid_data', message: 'The payment event could not be verified.' });
    return;
  }
  const event = parseEvent(raw);
  // Signed, but about another chef's account: accepted so that Stripe stops sending it, and not kept
  if (!event || event.account !== settings.account || event.livemode !== (settings.mode === 'live')) {
    res.status(200).json({ received: true, ignored: true });
    return;
  }
  next();
}

/** Medusa records a partial capture but does not tell the provider its amount, so Stripe would take the whole sum. */
export async function guardPartialCapture(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const amount = (req.body as { amount?: number } | undefined)?.amount;
  if (amount === undefined || amount === null) return next();
  const [payment] = await req.scope.resolve(Modules.PAYMENT).listPayments({ id: req.params.id }, { take: 1 });
  if (payment?.provider_id !== PROVIDER_ID || MathBN.eq(payment.amount as any, amount)) return next();
  res.status(400).json({ type: 'not_allowed', message: 'This payment can only be captured in full.' });
}

/** They take a session or an amount as given. The payment routes and the signed hook are the ways in. */
export const PAYMENT_WORKFLOWS = ['process-payment-workflow', 'capture-payment-workflow', 'refund-payment-workflow', 'refund-payments-workflow', 'create-payment-sessions'];
