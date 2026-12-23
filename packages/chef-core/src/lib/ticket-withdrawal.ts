/**
 * Phase 5.2C: withdrawing the unsold ticket of a booking that is being cancelled.
 *
 * Withdrawn means: the very ticket the acceptance made, still a draft in no sales channel, with no stock. Nothing is
 * deleted: the product, its price and its metadata stay as history, and the shared location is not touched. The state is
 * always read from those records, never inferred from the booking's status.
 *
 * Unsold means that no checkout, live order or stock reservation names it (ticket-sales.ts), and that no payment of the
 * store could be for it: one that cannot be attributed to some cart or order stops the cancellation, because unknown is
 * not unpaid. No money is ever moved here. Only cancelled ticket orders are checked with Stripe, before the lock.
 */
import type { ILockingModule } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, MedusaError, Modules } from '@medusajs/framework/utils';
import { checkPayments } from './payments/reconcile';
import { readTicketSales, ticketOperation } from './ticket-sales';
import { readBookingTicket, ticketStarted, type AcceptedBooking, type BookingTicketRecord } from './event-ticket';

type Container = { resolve: (key: string) => any };
export type WithdrawalStatus = 'withdrawn' | 'pending' | 'unverified';

const conflict = (message: string) => new MedusaError(MedusaError.Types.CONFLICT, message);
const NOT_OWN_TICKET =
  "The linked ticket or product could not be verified as this booking's own unsold ticket. Cancelling it is not supported yet. Nothing changed.";

/** Session states in which no money can be taken any more. */
const settled = (s: any) => s.status === 'canceled' || Boolean(s.payment?.canceled_at);

/** A payment that may have taken money, or still can, and names no cart or order with something in it. */
async function hasUnattributedPayment(container: Container) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const take = 200;
  for (let skip = 0; ; skip += take) {
    const { data } = await query.graph({
      entity: 'payment_collection',
      fields: ['id', 'status', 'payment_sessions.id', 'payment_sessions.status', 'payment_sessions.payment.id', 'payment_sessions.payment.canceled_at',
        'payments.id', 'payments.canceled_at', 'cart.id', 'cart.items.id', 'order.id', 'order.items.id'],
      pagination: { skip, take, order: { id: 'ASC' } },
    });
    for (const c of data) {
      const live = (c.payment_sessions ?? []).some((s: any) => !settled(s)) || (c.payments ?? []).some((p: any) => !p.canceled_at) ||
        // A total without the record behind it: something is missing
        (!['not_paid', 'canceled'].includes(c.status) && !c.payments?.length);
      if (live && !c.cart?.items?.length && !c.order?.items?.length) return true;
    }
    if (data.length < take) return false;
  }
}

/**
 * Why this ticket may still be sold, held or paid, or null. An order that was cancelled with its money back, or its
 * authorization voided, is history (`settled`): it does not hold the booking for ever.
 */
async function saleStop(container: Container, event: AcceptedBooking, ticket: BookingTicketRecord): Promise<string | null> {
  const { sales, problem } = await readTicketSales(container, event, ticket);
  const live = sales.filter((s) => !s.settled);
  const count = (rows: typeof live) => rows.reduce((sum, s) => sum + s.seats, 0);
  const tickets = (n: number) => `${n} ${n === 1 ? 'ticket is' : 'tickets are'}`;
  const orders = live.filter((s) => s.order !== 'none');
  if (orders.length) return `${tickets(count(orders))} in ${orders.length === 1 ? 'an order' : 'orders'}. Refund and cancel ${orders.length === 1 ? 'it' : 'them'} first`;
  const stray = live.filter((s) => s.problem);
  if (stray.length) return `${tickets(count(stray))} in a cart that could not be verified as a ticket checkout. It has to be looked into first`;
  if (live.length) return `${tickets(count(live))} held in a checkout. Use Check Payments, or wait until it expires`;
  if (ticket.reserved !== 0) return `${tickets(ticket.reserved)} reserved in stock, outside any order. Find the reservation in Inventory`;
  const reservations = await container.resolve(Modules.INVENTORY).listReservationItems({ inventory_item_id: ticket.itemId }, { select: ['id'], take: 1 });
  if (reservations.length) return 'stock of its ticket is reserved. Find the reservation in Inventory';
  if (problem) return problem.replace(/\.$/, '');
  if (await hasUnattributedPayment(container)) return 'this store has a payment that cannot be matched to an order, so it may belong to this booking';
  return null;
}

const unreadable = (container: Container, error: unknown) => {
  container.resolve(ContainerRegistrationKeys.LOGGER).warn(`[tickets] sales records unreadable: ${(error as Error)?.message}`);
  return "this ticket's sales and payment records could not be read";
};

/** An unreadable record is not evidence of anything: say so instead of a generic error. */
async function requireUnsold(container: Container, event: AcceptedBooking, ticket: BookingTicketRecord, action: string, consequence: string) {
  let why: string | null;
  try {
    why = await saleStop(container, event, ticket);
  } catch (error) {
    why = unreadable(container, error);
  }
  if (why) throw conflict(`${action}: ${why}. ${consequence} No payment was changed.`);
}

/**
 * Before the lock, because it asks Stripe: a cancelled ticket order counts as settled only if Stripe agrees that nothing
 * is held, kept or still on its way back. Orders that are not cancelled are refused later, with their own message.
 * `timeHeld` is only given for a cancellation that is being finished.
 */
export async function requireSettledOrders(container: Container, event: AcceptedBooking, timeHeld?: boolean): Promise<void> {
  const refuse = (why: string) => conflict(timeHeld === undefined
    ? `This booking cannot be cancelled here: ${why}. Nothing changed. No payment was changed.`
    : `This cancellation cannot be finished: ${why}. The booking is cancelled and its time ${timeHeld ? 'is still reserved' : 'was already released'}. No payment was changed.`);
  const ticket = event.productId ? await readBookingTicket(container, event) : null;
  if (!ticket) return;
  const { sales } = await readTicketSales(container, event, ticket).catch((error) => { throw refuse(unreadable(container, error)); });
  const settled = sales.filter((s) => s.settled);
  if (!settled.length) return;
  const { payments } = await checkPayments(container, false, new Map(settled.map((s) => [s.sessionId!, ticketOperation(s.cartId!)]))).catch(() => {
    throw refuse('its cancelled ticket orders could not be checked with Stripe');
  });
  if (payments.length !== settled.length || payments.some((p) => p.problems.length || !p.funds || p.funds.net !== 0 || p.funds.authorized || p.funds.refundPending))
    throw refuse('the refunds or released authorizations for cancelled ticket orders could not be verified. Check the payment records with Stripe before retrying');
}

/**
 * Before anything is written: the product this booking links must be its own complete, unsold ticket. Returns its ID, or
 * undefined for a booking without one. A ticket the booking does not link to is ambiguous, whatever the setting is now.
 */
export async function requireCancellableTicket(container: Container, event: AcceptedBooking): Promise<string | undefined> {
  if (!event.productId) {
    if (await ticketStarted(container, event.id)) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, NOT_OWN_TICKET);
    return undefined;
  }
  const ticket = await readBookingTicket(container, event);
  if (!ticket) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, NOT_OWN_TICKET);
  await requireUnsold(container, event, ticket, 'This booking cannot be cancelled here', 'Nothing changed.');
  // Full stock is what the acceptance made. None, before any cancellation, was somebody else's change.
  if (ticket.stocked !== ticket.quantity) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, NOT_OWN_TICKET);
  return event.productId;
}

/** Whether a cancelled booking's ticket is withdrawn. Undefined: it never had one. */
export async function ticketWithdrawal(container: Container, event: AcceptedBooking): Promise<WithdrawalStatus | undefined> {
  if (!event.productId) return (await ticketStarted(container, event.id)) ? 'unverified' : undefined;
  const ticket = await readBookingTicket(container, event);
  if (!ticket) return 'unverified';
  return ticket.stocked === 0 && ticket.reserved === 0 ? 'withdrawn' : 'pending';
}

/**
 * Withdraw under the same stock lock Medusa uses for reservations. The caller holds the attempt lock.
 * Zero stock proves withdrawal, not absence of a sale: check both again before releasing a pending time.
 */
export async function withdrawTicket(container: Container, event: AcceptedBooking, timeHeld: boolean): Promise<void> {
  const time = timeHeld ? 'its time is still reserved' : 'its time was already released';
  const notWithdrawn = `The booking is cancelled, but its ticket is not withdrawn, and ${time}.`;
  const unverified = () => conflict(`${notWithdrawn} The ticket could not be verified. Check it in Products.`);
  const unsold = (ticket: BookingTicketRecord, consequence: string) => requireUnsold(container, event, ticket, 'This cancellation cannot be finished', consequence);
  if (!event.productId) {
    if (await ticketStarted(container, event.id)) throw unverified();
    return;
  }
  let found = await readBookingTicket(container, event);
  if (!found) throw unverified();
  if (found.stocked !== 0) {
    const locking: ILockingModule = container.resolve(Modules.LOCKING);
    await locking.execute([found.itemId], async () => {
      const ticket = await readBookingTicket(container, event);
      if (!ticket) throw unverified();
      await unsold(ticket, notWithdrawn);
      await container.resolve(Modules.INVENTORY).updateInventoryLevels([{ inventory_item_id: ticket.itemId, location_id: ticket.locationId, stocked_quantity: 0 }]);
    });
    found = await readBookingTicket(container, event);
  }
  if (!found) throw unverified();
  // Before the plain check of the numbers: this one can say what holds the stock
  await unsold(found, `The booking is cancelled and ${time}.`);
  if (found.stocked !== 0) throw conflict(notWithdrawn);
}
