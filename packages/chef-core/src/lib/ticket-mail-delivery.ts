/**
 * Sends one queued notice of a ticket order, or finds out that it must not leave (see ticket-mail.ts).
 *
 * Every try asks again: is it still switched on, is it still this order's buyer, and does Stripe still show this very
 * capture or refund for this checkout. No lock is held while the email API is called, and no step here writes anything
 * but the notice's own record. The message Medusa stored at the first try is the one every later try sends.
 */
import type { ILockingModule } from '@medusajs/framework/types';
import { Modules, NotificationStatus } from '@medusajs/framework/utils';
import { deliverEmail, stopDelivery } from './deliver-email';
import { composeTicketMail } from './request-emails';
import { checkoutLock, readMailEvidence, verifyOrderPayment } from './ticket-checkout';
import { DEDUPLICATION_MS, isOver, MAIL_ATTEMPTS, mailKey, queueTicketMail, stoppedMail, ticketMailSettings, writeMail, type MailRecord, type StoredMail, type TicketMail } from './ticket-mail';

type Container = { resolve<T = any>(key: string): T };

/** Never send this one. Anything else that goes wrong is tried again. */
class Stop extends Error {}
/** The email API refused it: it was not accepted. Its other answers, or none, leave that open. */
const wasRefused = (error: unknown) => /The email API answered 4(?!08|09)\d\d\b/.test(String((error as Error)?.message));

export async function deliverTicketMail(container: Container, mail: TicketMail): Promise<void> {
  const read = async (): Promise<StoredMail> => {
    const [payment] = await container.resolve(Modules.PAYMENT).listPayments({ id: mail.paymentId }, { take: 1 });
    if (!payment) stopDelivery('Ticket notice stopped: its payment is gone');
    return payment.metadata?.[mail.slot] ?? { version: 1, kind: mail.kind, key: mail.key, to: mail.to, cents: mail.cents, state: 'queued', tries: 0, at: '' };
  };
  const write = (record: MailRecord) => writeMail(container, mail.paymentId, mail.slot, record);
  const before = await read();
  // Queued twice (a stop between the event and its record), for a buyer who is no longer this one: the record decides
  if (before.state === 'off' || before.state === 'stopped') return stopDelivery('Ticket notice was stopped');
  if (before.state === 'accepted') return;
  if (isOver(before)) return stopDelivery('Ticket notice has no attempts left');
  if (before.to !== mail.to || before.key !== mail.key || before.cents !== mail.cents) return;

  const [sent] = await container.resolve(Modules.NOTIFICATION).listNotifications({ idempotency_key: mail.key }, { take: 1 });
  if (sent?.status === NotificationStatus.SUCCESS) return write({ ...before, state: 'accepted', why: null });

  let record: MailRecord = { ...before, tries: before.tries + 1 };
  const maybeSent = Boolean(before.handoffAt);
  const stop = async (why: string): Promise<never> => {
    // An earlier try may have reached the buyer: stopping now does not make that untrue
    await write(stoppedMail(record, why));
    return stopDelivery(`Ticket notice stopped: ${why}`);
  };
  if (maybeSent && Date.now() - Date.parse(before.handoffAt!) > DEDUPLICATION_MS) return stop('an earlier try may have been accepted, and it is too late to repeat it safely');

  const requireOn = () => {
    const settings = ticketMailSettings(container);
    if (!settings) throw new Stop('ticket receipts are off');
    if (mailKey(settings.payments, mail.key.split('/').pop()!, mail.refundId) !== mail.key) throw new Stop('the store or its payment account changed');
    return settings;
  };
  const requireBuyer = async () => {
    const [order] = await container.resolve(Modules.ORDER).listOrders({ id: mail.orderId }, { select: ['id', 'email'], take: 1 });
    if (order?.email !== mail.to) throw new Stop("the order's email address changed");
  };
  const verify = async () => {
    requireOn();
    await requireBuyer();
    const evidence = await readMailEvidence(container, mail);
    if (evidence.sale.orderId !== mail.orderId) throw new Stop('its order changed');
    requireOn(); // reading Stripe takes a while
    return evidence;
  };
  let handedOff = false;
  try {
    const evidence = await verify();
    await deliverEmail(
      container,
      mail.key,
      async (settings) => composeTicketMail(container, settings, mail, evidence),
      async (message) => {
        requireOn();
        await requireBuyer();
        if (message.to !== mail.to) throw new Stop("the order's email address changed");
        record = { ...record, state: 'sending', handoffAt: record.handoffAt ?? new Date().toISOString(), why: null };
        await write(record);
        handedOff = true;
        return message;
      },
    );
  } catch (error) {
    if (error instanceof Stop) return stop(error.message);
    if (handedOff && !maybeSent && wasRefused(error)) record = { ...record, state: 'failed', handoffAt: null, why: 'the email service refused it' };
    else if (handedOff || maybeSent) record = { ...record, state: 'uncertain', why: 'the email service did not confirm it' };
    else record = { ...record, state: record.tries >= MAIL_ATTEMPTS ? 'failed' : record.state === 'failed' ? 'failed' : 'queued', why: 'the payment could not be verified' };
    await write(record);
    if (isOver(record)) stopDelivery(`Ticket notice given up: ${record.why}`);
    throw error;
  }
  await write({ ...record, state: 'accepted', why: null });
}

/** Verifies one checkout's order with Stripe and queues the notices it is missing. Quiet when there is nothing to say yet. */
export async function checkTicketMail(container: Container, cartId: string): Promise<void> {
  await container.resolve<ILockingModule>(Modules.LOCKING).execute(checkoutLock(cartId), async () => {
    const verified = await verifyOrderPayment(container, cartId);
    if (verified) await queueTicketMail(container, verified.sale, verified.report);
  });
}
