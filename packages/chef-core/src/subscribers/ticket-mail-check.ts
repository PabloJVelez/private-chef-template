/** Verifies a ticket order's money with Stripe and queues its missing notices. Tried again while Stripe cannot be read. */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { TICKET_MAIL_CHECK_EVENT } from '../lib/ticket-mail';
import { checkTicketMail } from '../lib/ticket-mail-delivery';

export default async function ticketMailCheckHandler({ event: { data }, container }: SubscriberArgs<{ cartId: string }>) {
  await checkTicketMail(container as any, data.cartId);
}
export const config: SubscriberConfig = { event: TICKET_MAIL_CHECK_EVENT, context: { subscriberId: 'chef-ticket-mail-check' } };
