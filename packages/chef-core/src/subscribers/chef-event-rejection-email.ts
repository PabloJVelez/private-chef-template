/** Tells the guest that their request was rejected, from apps/medusa/src/subscribers/chef-event-rejected.ts. */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { deliverEmail } from '../lib/deliver-email';
import { composeRejectionEmail, rejectionEmailKey } from '../lib/request-emails';
import { REJECTION_EMAIL_EVENT } from '../modules/chef-event/emails';

export default async function chefEventRejectionEmailHandler({ event: { data }, container }: SubscriberArgs<{ chefEventId: string; to: string }>) {
  const [request] = await (container.resolve('chefEventModuleService') as any).listChefEvents({ id: data.chefEventId }, { take: 1 });
  if (!request) return;
  await deliverEmail(container as any, rejectionEmailKey(data.chefEventId, data.to), (settings) => composeRejectionEmail(container as any, settings, request, data.to));
}

export const config: SubscriberConfig = {
  event: REJECTION_EMAIL_EVENT,
  context: { subscriberId: 'chef-event-rejection-email' },
};
