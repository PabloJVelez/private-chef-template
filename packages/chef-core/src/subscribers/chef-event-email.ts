/**
 * Sends one email of a new request, from apps/medusa/src/subscribers/chef-event-requested.ts. The template sent every
 * email in one handler, so a failure for one recipient repeated or skipped the others; here each has its own event.
 *
 * The notification Medusa stores is the message: a retry sends that same one, even if the menu was renamed since.
 */
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { Modules, NotificationStatus } from '@medusajs/framework/utils';
import { chefEmailSettings, composeRequestEmail, requestEmailKey } from '../lib/request-emails';
import { REQUEST_EMAIL_EVENT, type RequestEmail } from '../modules/chef-event/emails';

export default async function chefEventEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<RequestEmail & { chefEventId: string }>) {
  const notifications = container.resolve(Modules.NOTIFICATION) as any;
  const settings = chefEmailSettings(container as any);
  if (!settings) {
    container.resolve('logger').warn(`Email is off: the ${data.kind} email of request ${data.chefEventId} was not sent`);
    return;
  }
  const [request] = await (container.resolve('chefEventModuleService') as any).listChefEvents({ id: data.chefEventId }, { take: 1 });
  // removed before its emails left: there is nothing to tell anyone
  if (!request) return;

  const [existing] = await notifications.listNotifications({ idempotency_key: requestEmailKey(data.chefEventId, data) }, { take: 1 });
  if (existing?.status === NotificationStatus.SUCCESS) return;
  // The store stopped while this email was being sent. Medusa only sends a stored notification again when it failed,
  // and would otherwise report success for an email that may never have left.
  if (existing?.status === NotificationStatus.PENDING) {
    await notifications.updateNotifications({ id: existing.id, status: NotificationStatus.FAILURE });
  }
  const message = existing
    ? {
        to: existing.to,
        from: existing.from,
        channel: existing.channel,
        template: existing.template,
        data: existing.data,
        idempotency_key: existing.idempotency_key,
      }
    : await composeRequestEmail(container as any, settings, request, data);
  await notifications.createNotifications(message);
}

export const config: SubscriberConfig = {
  event: REQUEST_EMAIL_EVENT,
  context: { subscriberId: 'chef-event-email' },
};
