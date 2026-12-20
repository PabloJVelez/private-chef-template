/**
 * Sends one email of a new request, from apps/medusa/src/subscribers/chef-event-requested.ts. The template sent every
 * email in one handler, so a failure for one recipient repeated or skipped the others; here each has its own event.
 */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { deliverEmail, stopDelivery } from '../lib/deliver-email';
import { composeRequestEmail, requestEmailKey } from '../lib/request-emails';
import { REQUEST_EMAIL_EVENT, type RequestEmail } from '../modules/chef-event/emails';

// The address belongs to the original submission. Never redirect that mail to a new
// address, or send an acknowledgment that says PENDING after the request ended.
function requirePendingGuest(request: { status: string; email: string } | undefined, to: string) {
  if (request?.status !== 'pending') stopDelivery('Guest acknowledgment stopped: request no longer pending');
  if (request.email !== to) stopDelivery('Guest acknowledgment stopped: recipient changed');
}

export default async function chefEventEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<RequestEmail & { chefEventId: string }>) {
  const events = container.resolve('chefEventModuleService') as any;
  const readRequest = async () => (await events.listChefEvents({ id: data.chefEventId }, { take: 1 }))[0];
  const request = await readRequest();
  // removed before its emails left: there is nothing to tell anyone
  if (!request) return;
  const withoutFreeText = (message: any) => ({ ...message, data: { ...message.data, booking: { ...message.data.booking, notes: '', special_requirements: '' } } });
  await deliverEmail(
    container as any,
    requestEmailKey(data.chefEventId, data),
    async (settings) => {
      if (data.kind === 'guest') requirePendingGuest(request, data.to);
      const message = await composeRequestEmail(container as any, settings, request, data);
      // The chef can edit Notes and Special Requirements before this first attempt: they may no longer be the guest's words
      const edited = new Date(request.updated_at).getTime() !== new Date(request.created_at).getTime();
      return data.kind === 'guest' && edited ? withoutFreeText(message) : message;
    },
    async (message) => {
      if (data.kind === 'chef') return message;
      // The request can change while composing, or between attempts. A stored retry
      // skips composition. Check it too, without changing a previously sent payload.
      requirePendingGuest(await readRequest(), data.to);
      if (message.to !== data.to) stopDelivery('Guest acknowledgment stopped: recipient changed');
      return data.guestSubmitted === true ? message : withoutFreeText(message);
    },
  );
}

export const config: SubscriberConfig = {
  event: REQUEST_EMAIL_EVENT,
  context: { subscriberId: 'chef-event-email' },
};
