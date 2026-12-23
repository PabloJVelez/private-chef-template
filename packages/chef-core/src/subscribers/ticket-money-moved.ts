/**
 * An order was placed, or a payment captured or refunded, by whichever route. Medusa delivers these once: all this does
 * is queue a check that is retried. Orders and payments without a ticket checkout stop here.
 */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { OrderWorkflowEvents, PaymentEvents } from '@medusajs/framework/utils';
import { requestMailCheck } from '../lib/ticket-mail';

export default async function ticketMoneyMovedHandler({ event: { name, data }, container }: SubscriberArgs<{ id: string }>) {
  await requestMailCheck(container as any, name === OrderWorkflowEvents.PLACED ? { orderId: data.id } : { paymentId: data.id });
}
export const config: SubscriberConfig = {
  event: [OrderWorkflowEvents.PLACED, PaymentEvents.CAPTURED, PaymentEvents.REFUNDED],
  context: { subscriberId: 'chef-ticket-money-moved' },
};
