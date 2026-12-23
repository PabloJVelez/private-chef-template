/**
 * Phase 5.2E: what the buyer of an isolated ticket order is told by email. One receipt per capture and one notice per
 * refund that has succeeded, off unless the app sets `chefTickets.receipts` and has payment and email settings.
 *
 * There is no ledger of its own. Each notice is a record in the metadata of Medusa's own payment, under its own key:
 * whom it is for, the exact amount, and what became of it. The message is Medusa's stored notification, and the work is
 * one event in the store's outbox (subscribers/ticket-mail.ts). Nothing here can charge, refund, order or release.
 *
 * Decided once, when the store first verifies the money: a checkout is marked when it starts, only while receipts are
 * on, so an earlier purchase never gets one. A capture or refund first seen while they are off is recorded as `off`,
 * and turning them on later sends nothing for it.
 */
import { ContainerRegistrationKeys, Modules, NotificationStatus } from '@medusajs/framework/utils';
import { ticketSettings } from './event-ticket';
import { paymentSettings, PROVIDER_ID, type ChefPaymentSettings } from './payments/config';
import type { PaymentReport } from './payments/reconcile';
import { isRefundRecord, type PaymentData } from './payments/record';
import { chefEmailSettings, type ChefEmailSettings } from './request-emails';
import { MAIL_MARK, saleOf, type TicketSale } from './ticket-sales';

type Container = { resolve: (key: string) => any };

export const TICKET_MAIL_EVENT = 'chef-ticket.mail-requested';
/** "Look at this checkout's money": verifies it with Stripe, then queues what is missing. */
export const TICKET_MAIL_CHECK_EVENT = 'chef-ticket.mail-check';
/** Attempts of one event and, over all events, of one message: about half an hour. */
export const MAIL_ATTEMPTS = 12;
/** The email API forgets a key after 24 hours. Past this, sending again could be a second email. */
export const DEDUPLICATION_MS = 23 * 3600_000;
/** Longer than the outbox ever waits between two tries: after this, the event that carried the message is gone. */
const ABANDONED_MS = 3600_000;

export type MailState = 'queued' | 'sending' | 'accepted' | 'failed' | 'uncertain' | 'stopped' | 'off';
export type MailRecord = {
  version: 1; kind: 'receipt' | 'refund'; key: string; to: string; cents: number; state: MailState; tries: number; at: string;
  /** When the first try that the email API may have accepted began. */
  handoffAt?: string | null;
  why?: string | null;
};
// A disabled notice has no message to send. Do not invent a recipient or a key for a missing record.
export type StoredMail = MailRecord | { version: 1; state: 'off'; at: string };
export type TicketMail = { cartId: string; orderId: string; paymentId: string; slot: string; refundId: string | null; kind: MailRecord['kind']; key: string; to: string; cents: number };

export function ticketMailSettings(container: Container): { email: ChefEmailSettings; payments: ChefPaymentSettings } | null {
  const [email, payments] = [chefEmailSettings(container), paymentSettings(container)];
  return ticketSettings(container)?.receipts === true && email && payments ? { email, payments } : null;
}

const PREFIX = 'chef_mail:';
const RECEIPT = `${PREFIX}receipt`;
export const slotOf = (refundId: string | null) => (refundId ? PREFIX + refundId : RECEIPT);
/** Store, account and the capture or refund itself: never the webhook, the booking or the amount. Stripe captures a payment once. */
export const mailKey = (payments: Pick<ChefPaymentSettings, 'store' | 'account'>, intentId: string, refundId: string | null) =>
  refundId ? `ticket-refund/${payments.store}/${payments.account}/${refundId}` : `ticket-receipt/${payments.store}/${payments.account}/${intentId}`;

export const isOver = (record: MailRecord) => ['accepted', 'stopped', 'off'].includes(record.state) || record.tries >= MAIL_ATTEMPTS;
const abandoned = (record: MailRecord) => !isOver(record) && Date.now() - Date.parse(record.at) > ABANDONED_MS;

/** Medusa merges metadata key by key, so two notices of one payment never overwrite each other. */
export async function writeMail(container: Container, paymentId: string, slot: string, record: StoredMail) {
  await container.resolve(Modules.PAYMENT).updatePayment({ id: paymentId, metadata: { [slot]: { ...record, at: new Date().toISOString() } } });
}

/** Stored provider data is not a typed API response. Keep known notices even if another entry is damaged. */
export function noticesOf(payment: { data?: PaymentData; captures?: unknown[] }) {
  const due: { refundId: string | null; cents: number | null; off?: boolean }[] = [];
  if (payment.captures?.length) due.push({ refundId: null, cents: null, off: payment.data?.receipt_off });
  const refunds = payment.data?.refunds;
  if (!Array.isArray(refunds)) return { due, unreadable: true };
  let unreadable = false;
  for (const r of refunds) {
    if (!isRefundRecord(r)) {
      unreadable = true;
      continue;
    }
    if (r.status === 'succeeded') due.push({ refundId: r.id, cents: r.amount, off: r.notice_off });
  }
  return { due, unreadable };
}

/**
 * Queues each notice this order calls for and does not have. The caller holds the checkout's lock and has just compared
 * the payment with Stripe (`report`). The event is written before the record: a stop in between leaves an event that
 * finds no record, and a later check that queues a second one with the same key. That is still one email.
 */
export async function queueTicketMail(container: Container, sale: TicketSale, report: PaymentReport): Promise<void> {
  if (!sale.mails || !sale.orderId || !sale.cartId || !sale.email || sale.problem || !report.funds || !report.intent || report.payment !== sale.paymentId) return;
  const payment = await container.resolve(Modules.PAYMENT).retrievePayment(sale.paymentId, { relations: ['captures'] });
  const settings = ticketMailSettings(container);
  const notices = noticesOf(payment);
  if (notices.unreadable) throw new Error('Unreadable refund history: ticket email not queued.');
  for (const due of notices.due) {
    const cents = due.cents ?? report.funds.captured;
    if (!due.refundId && cents !== sale.cents) continue;
    const slot = slotOf(due.refundId);
    const existing = payment.metadata?.[slot] as StoredMail | undefined;
    if (existing?.state === 'off' || (existing && !abandoned(existing))) continue;
    if (due.off || !settings) {
      if (!existing) await writeMail(container, payment.id, slot, { version: 1, state: 'off', at: '' });
      continue;
    }
    const { store, connected_account_id: account } = payment.data as PaymentData;
    const key = mailKey({ store, account }, report.intent, due.refundId);
    const mail: TicketMail = { cartId: sale.cartId, orderId: sale.orderId, paymentId: payment.id, slot, refundId: due.refundId, kind: due.refundId ? 'refund' : 'receipt', key, to: existing?.to ?? sale.email, cents };
    await container.resolve(Modules.EVENT_BUS).emit({ name: TICKET_MAIL_EVENT, data: mail }, { attempts: MAIL_ATTEMPTS });
    await writeMail(container, payment.id, slot, existing ?? { version: 1, kind: mail.kind, key, to: mail.to, cents, state: 'queued', tries: 0, at: '' });
  }
}

/** The marked checkout behind an order or a payment, or null: nothing else is ever looked at. */
export async function mailedCheckout(container: Container, { orderId, paymentId }: { orderId?: string; paymentId?: string }): Promise<string | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  let metadata: any;
  if (orderId) ({ metadata } = (await query.graph({ entity: 'order', fields: ['metadata'], filters: { id: orderId } })).data[0] ?? {});
  else {
    const [payment] = await container.resolve(Modules.PAYMENT).listPayments({ id: paymentId, provider_id: PROVIDER_ID }, { take: 1 });
    if (!payment) return null;
    ({ metadata } = (await query.graph({ entity: 'payment_collection', fields: ['metadata'], filters: { id: payment.payment_collection_id } })).data[0] ?? {});
  }
  const cartId = saleOf(metadata)?.cart;
  if (typeof cartId !== 'string' || !cartId) return null;
  const [cart] = await container.resolve(Modules.CART).listCarts({ id: cartId }, { take: 1 });
  return cart?.metadata?.[MAIL_MARK] ? cartId : null;
}

/** Asks for a check that is tried again until Stripe can be read. A store without ticket sales queues nothing. */
export async function requestMailCheck(container: Container, of: { orderId?: string; paymentId?: string }) {
  const cartId = await mailedCheckout(container, of);
  if (cartId) await container.resolve(Modules.EVENT_BUS).emit({ name: TICKET_MAIL_CHECK_EVENT, data: { cartId } }, { attempts: MAIL_ATTEMPTS });
}

/** For Admin. `accepted` is the email API's answer, never proof of arrival. `missing`: due, and not queued yet. */
export type MailSummary = { kind: MailRecord['kind']; cents: number; state: Exclude<MailState, 'sending'> | 'missing'; retrying: boolean; needsCheck: boolean; at: string | null };
export function mailSummary(sale: Pick<TicketSale, 'mails' | 'orderId' | 'cents' | 'problem'>, payment: any): MailSummary[] {
  if (!sale.mails || !sale.orderId || !payment) return [];
  return noticesOf(payment).due.map(({ refundId, cents, off }) => {
    const record = payment.metadata?.[slotOf(refundId)] as StoredMail | undefined;
    const base = { kind: refundId ? ('refund' as const) : ('receipt' as const), cents: cents ?? sale.cents };
    if (!record) return { ...base, state: off ? 'off' : 'missing', retrying: false, needsCheck: !off, at: null };
    if (record.state === 'off') return { ...base, state: 'off', retrying: false, needsCheck: false, at: record.at };
    // Only the record distinguishes a stranded attempt from a final failure or uncertain handoff.
    const needsCheck = abandoned(record);
    // Being sent right now, or the store stopped while it was: nobody knows whether the email left
    return { ...base, cents: record.cents, state: record.state === 'sending' ? 'uncertain' : record.state, retrying: !isOver(record) && !needsCheck, needsCheck, at: record.at };
  });
}

async function* outstandingMail(container: Container) {
  const take = 200;
  for (let skip = 0; ; skip += take) {
    const payments = await container.resolve(Modules.PAYMENT).listPayments({ provider_id: PROVIDER_ID }, { take, skip, order: { id: 'ASC' }, relations: ['captures'] });
    for (const payment of payments) {
      let markedOrder: boolean | undefined;
      const { due, unreadable } = noticesOf(payment);
      // A suppression saved with the money needs no order lookup and cannot strand a missing notice.
      const slots = new Set<string>();
      for (const { refundId, off } of due) {
        const slot = slotOf(refundId);
        if (!off || payment.metadata?.[slot]) slots.add(slot);
      }
      if (unreadable) {
        // Block rollback, but still stop this payment's recorded notices and continue with other payments.
        yield null;
        for (const key of Object.keys(payment.metadata ?? {})) if (key.startsWith(PREFIX)) slots.add(key);
      }
      for (const slot of slots) {
        const record = payment.metadata?.[slot] as StoredMail | undefined;
        if (record) {
          if (record.state === 'off' || isOver(record)) continue;
        } else {
          // A stop between enqueue and writeMail leaves no record. Exclude unmarked checkouts and money without an order.
          if (markedOrder === undefined) {
            const cartId = await mailedCheckout(container, { paymentId: payment.id });
            markedOrder = !!cartId && !!(await container.resolve(ContainerRegistrationKeys.QUERY).graph({ entity: 'order_cart', fields: ['order_id'], filters: { cart_id: cartId } })).data.length;
          }
          if (!markedOrder) continue;
        }
        yield { paymentId: payment.id as string, slot, record };
      }
    }
    if (payments.length < take) return;
  }
}

/** Never allow a downgrade with incomplete mail or unreadable evidence. */
export async function ticketMailOutstanding(container: Container): Promise<boolean> {
  for await (const _ of outstandingMail(container)) return true;
  return false;
}

/** A possible handoff stays uncertain even when no further attempt is allowed. */
export const stoppedMail = (record: MailRecord, why: string): MailRecord =>
  record.handoffAt ? { ...record, state: 'uncertain', tries: MAIL_ATTEMPTS, why } : { ...record, state: 'stopped', why };

/**
 * Called once at store startup, before requests and before the outbox drains. A retry may not run at all while
 * this setting is off. Persist the stop here, even for abandoned notices. Never contact a provider at startup.
 */
export async function stopDisabledTicketMail(container: Container): Promise<void> {
  if (ticketMailSettings(container)) return;
  for await (const notice of outstandingMail(container)) {
    if (notice === null) continue; // Unreadable history alone is not a notice. Storage or stop failures still propagate.
    const { paymentId, slot, record } = notice;
    if (!record) {
      await writeMail(container, paymentId, slot, { version: 1, state: 'off', at: '' });
      continue;
    }
    // The previous Worker may have stopped after Medusa recorded success but before we updated the payment.
    const [sent] = await container.resolve(Modules.NOTIFICATION).listNotifications({ idempotency_key: record.key }, { take: 1 });
    await writeMail(container, paymentId, slot, sent?.status === NotificationStatus.SUCCESS
      ? { ...record, state: 'accepted', why: null }
      : stoppedMail(record, 'ticket receipts are off'));
  }
}
