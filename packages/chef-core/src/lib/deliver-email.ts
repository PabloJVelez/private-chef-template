/**
 * Sends one queued email of a request through Medusa's Notification Module. The notification Medusa stores is the
 * message: a retry sends that same one, whatever changed on the request, its menu or the store since.
 */
import { Modules, NotificationStatus } from '@medusajs/framework/utils';
import { chefEmailSettings, type ChefEmailSettings } from './request-emails';

type Container = { resolve: (key: string) => any };
type Message = { data: Record<string, any>; [field: string]: unknown };

// Returning would record a successful delivery. These jobs must not run again.
export function stopDelivery(reason: string): never {
  throw Object.assign(new Error(reason), { name: 'UnrecoverableError' });
}

export async function deliverEmail(
  container: Container,
  key: string,
  compose: (settings: ChefEmailSettings) => Promise<Message>,
  /** Last eligibility and privacy checks, including on a stored retry. */
  prepare: (message: Message) => Message | Promise<Message> = (message) => message,
) {
  const notifications = container.resolve(Modules.NOTIFICATION);
  const [existing] = await notifications.listNotifications({ idempotency_key: key }, { take: 1 });
  if (existing?.status === NotificationStatus.SUCCESS) return;
  // The store stopped while this email was being sent. Medusa only sends a stored notification again when it failed,
  // and would otherwise report success for an email that may never have left.
  if (existing?.status === NotificationStatus.PENDING) {
    await notifications.updateNotifications({ id: existing.id, status: NotificationStatus.FAILURE });
  }
  const settings = chefEmailSettings(container);
  if (!settings) {
    // An operator stopped sending after this message was queued. A return would record a delivery
    // receipt; an ordinary error could send it later. Stop this one job, not the other recipients.
    stopDelivery('Email is off: stopped delivery of a queued request email');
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
    : await compose(settings);
  await notifications.createNotifications(await prepare(message));
}
