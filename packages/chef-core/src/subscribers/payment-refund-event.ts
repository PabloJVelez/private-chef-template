/**
 * Refund news from Stripe: a refund that was pending has succeeded or failed, or one was made in Stripe's Dashboard.
 * Same signed, queued event as Medusa's own payment subscriber, which handles `payment_intent.*` and ignores these.
 */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { Modules, PaymentWebhookEvents } from '@medusajs/framework/utils';
import { PROVIDER_ID, paymentSettings } from '../lib/payments/config';
import { assertOwned } from '../lib/payments/record';
import { reconcileRefunds } from '../lib/payments/reconcile';
import { parseEvent, rawBytes, validSignature } from '../lib/payments/signature';
import { StripeApi } from '../lib/payments/stripe-api';
import { requestMailCheck } from '../lib/ticket-mail';

type Hook = { provider: string; payload: { rawData: unknown; headers: Record<string, unknown> } };

export default async function paymentRefundEventHandler({ event: { data }, container }: SubscriberArgs<Hook>) {
  if ((data.provider.startsWith('pp_') ? data.provider : `pp_${data.provider}`) !== PROVIDER_ID) return;
  const settings = paymentSettings(container as any);
  const raw = rawBytes(data.payload.rawData);
  if (!settings || !raw || !validSignature(raw, data.payload.headers?.['stripe-signature'], settings.webhookSecret)) throw new Error('The payment event could not be verified.');
  const event = parseEvent(raw);
  if (!event || event.account !== settings.account || event.livemode !== (settings.mode === 'live') || !/^(refund|charge\.refund(ed)?)(\.|$)/.test(event.type)) return;
  const intent = event.data.object.payment_intent;
  if (typeof intent !== 'string') return;
  const pi = await new StripeApi(settings).retrieve(intent);
  if (pi.livemode !== (settings.mode === 'live') || pi.metadata?.chef_mode !== settings.mode ||
      pi.metadata?.chef_store !== settings.store || !pi.metadata.session_id) return;
  const [payment] = await (container.resolve(Modules.PAYMENT) as any).listPayments({ payment_session_id: pi.metadata.session_id }, { take: 1 });
  // the capture may not be recorded yet: trying again is right, and reconciliation finds it if that runs out
  if (!payment) throw new Error('This refund is for a payment that is not recorded here yet.');
  assertOwned(settings, pi, payment.data);
  await reconcileRefunds(container as any, settings, payment.id);
  // Recorded without a Medusa workflow, so no `payment.refunded` follows
  await requestMailCheck(container as any, { paymentId: payment.id });
}

export const config: SubscriberConfig = {
  event: PaymentWebhookEvents.WebhookReceived,
  context: { subscriberId: 'chef-payment-refund-event' },
};
