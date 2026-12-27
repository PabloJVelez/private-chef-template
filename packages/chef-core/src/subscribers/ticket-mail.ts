/** One receipt or refund notice of a ticket order (lib/ticket-mail-delivery.ts). Its own event, so each is retried alone. */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { TICKET_MAIL_EVENT, type TicketMail } from '../lib/ticket-mail';
import { deliverTicketMail } from '../lib/ticket-mail-delivery';

export default async function ticketMailHandler({ event: { data }, container }: SubscriberArgs<TicketMail>) {
  await deliverTicketMail(container as any, data);
}
export const config: SubscriberConfig = { event: TICKET_MAIL_EVENT, context: { subscriberId: 'chef-ticket-mail' } };
