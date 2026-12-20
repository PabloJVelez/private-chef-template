/**
 * Sends one email of a new request, from apps/medusa/src/subscribers/chef-event-requested.ts. The template sent every
 * email in one handler, so a failure for one recipient repeated or skipped the others; here each has its own event.
 */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { deliverEmail } from '../lib/deliver-email';
import { composeRequestEmail, requestEmailKey } from '../lib/request-emails';
import { REQUEST_EMAIL_EVENT, type RequestEmail } from '../modules/chef-event/emails';

export default async function chefEventEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<RequestEmail & { chefEventId: string }>) {
  const [request] = await (container.resolve('chefEventModuleService') as any).listChefEvents({ id: data.chefEventId }, { take: 1 });
  // removed before its emails left: there is nothing to tell anyone
  if (!request) return;
  const withoutFreeText = (message: any) => ({ ...message, data: { ...message.data, booking: { ...message.data.booking, notes: '', special_requirements: '' } } });
  // Admin opt-in permits an acknowledgment, not the chef's free text. Apply this to stored retries too.
  const guestWrote = data.kind === 'chef' || data.guestSubmitted === true;
  await deliverEmail(
    container as any,
    requestEmailKey(data.chefEventId, data),
    async (settings) => {
      const message = await composeRequestEmail(container as any, settings, request, data);
      // The chef can edit Notes and Special Requirements before this first attempt: they may no longer be the guest's words
      const edited = new Date(request.updated_at).getTime() !== new Date(request.created_at).getTime();
      return data.kind === 'guest' && edited ? withoutFreeText(message) : message;
    },
    (message) => (guestWrote ? message : withoutFreeText(message)),
  );
}

export const config: SubscriberConfig = {
  event: REQUEST_EMAIL_EVENT,
  context: { subscriberId: 'chef-event-email' },
};
