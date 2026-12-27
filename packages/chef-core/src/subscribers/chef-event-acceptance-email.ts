/** Tells the guest that their request was accepted, from apps/medusa/src/subscribers/chef-event-accepted.ts, without the ticket. */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { deliverEmail, stopDelivery } from '../lib/deliver-email';
import { acceptanceEmailKey, composeAcceptanceEmail } from '../lib/request-emails';
import { ACCEPTANCE_EMAIL_EVENT } from '../modules/chef-event/emails';

type Data = { chefEventId: string; attemptId: string; to: string };

// Only for the acceptance that queued it, and only to the address it was queued for.
function requireAccepted(request: Record<string, any> | undefined, { attemptId, to }: Data) {
  if (request?.status !== 'confirmed' || request.acceptanceExecution !== attemptId) stopDelivery('Acceptance notice stopped: the request is no longer accepted');
  if (request.email !== to) stopDelivery('Acceptance notice stopped: recipient changed');
}

export default async function chefEventAcceptanceEmailHandler({ event: { data }, container }: SubscriberArgs<Data>) {
  const events = container.resolve('chefEventModuleService') as any;
  const read = async () => (await events.listChefEvents({ id: data.chefEventId }, { take: 1 }))[0];
  const request = await read();
  if (!request) return;
  await deliverEmail(
    container as any,
    acceptanceEmailKey(data.chefEventId, data.attemptId, data.to),
    async (settings) => {
      requireAccepted(request, data);
      return composeAcceptanceEmail(container as any, settings, request, data.attemptId, data.to);
    },
    // Again just before handing over, for a stored retry too
    async (message) => {
      requireAccepted(await read(), data);
      if (message.to !== data.to) stopDelivery('Acceptance notice stopped: recipient changed');
      return message;
    },
  );
}

export const config: SubscriberConfig = {
  event: ACCEPTANCE_EMAIL_EVENT,
  context: { subscriberId: 'chef-event-acceptance-email' },
};
