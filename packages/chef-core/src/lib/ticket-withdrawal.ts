/**
 * Phase 5.2C: withdrawing the unsold ticket of a booking that is being cancelled.
 *
 * Withdrawn means: the very ticket the acceptance made, still a draft in no sales channel, with no stock. Nothing is
 * deleted: the product, its price and its metadata stay as history, and the shared location is not touched. The state is
 * always read from those records, never inferred from the booking's status.
 *
 * Unsold means that no cart, order or stock reservation names it, and that no payment of the store could be for it.
 * Nothing links a payment to a booking yet (checkout, a later phase), so a payment that cannot be attributed to some
 * other cart or order stops the cancellation: unknown is not unpaid. This only reads local records. It calls no payment
 * provider and moves no money.
 */
import type { ILockingModule } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, MedusaError, Modules } from '@medusajs/framework/utils';
import { readBookingTicket, ticketStarted, type AcceptedBooking, type BookingTicketRecord } from './event-ticket';

type Container = { resolve: (key: string) => any };
export type WithdrawalStatus = 'withdrawn' | 'pending' | 'unverified';

const conflict = (message: string) => new MedusaError(MedusaError.Types.CONFLICT, message);
export const TICKET_NOT_WITHDRAWN = 'The booking is cancelled, but its ticket is not withdrawn yet, so its time is still reserved.';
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

/** Why this ticket is not provably unsold, or null. Its own lines are searched by variant, product and SKU. */
async function saleStop(container: Container, ticket: BookingTicketRecord): Promise<string | null> {
  const any = { $or: [{ variant_id: ticket.variantId }, { product_id: ticket.productId }, { variant_sku: ticket.sku }] };
  const one = { select: ['id'], take: 1 };
  if ((await container.resolve(Modules.ORDER).listOrderLineItems(any, { ...one, withDeleted: true })).length) return 'its ticket is in an order';
  if ((await container.resolve(Modules.INVENTORY).listReservationItems({ inventory_item_id: ticket.itemId }, one)).length || ticket.reserved !== 0)
    return 'stock of its ticket is reserved';
  if ((await container.resolve(Modules.CART).listLineItems(any, one)).length) return 'its ticket is in a cart';
  if (await hasUnattributedPayment(container)) return 'this store has a payment that cannot be matched to an order, so it may belong to this booking';
  return null;
}

/** An unreadable record is not evidence of anything: say so instead of a generic error. */
async function requireUnsold(container: Container, ticket: BookingTicketRecord, consequence: string) {
  let why: string | null;
  try {
    why = await saleStop(container, ticket);
  } catch (error) {
    container.resolve(ContainerRegistrationKeys.LOGGER).warn(`[tickets] sales records unreadable: ${(error as Error)?.message}`);
    why = "this ticket's sales and payment records could not be read";
  }
  if (why) throw conflict(`This booking cannot be cancelled here: ${why}. ${consequence} No payment was changed.`);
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
  await requireUnsold(container, ticket, 'Nothing changed.');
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
export async function withdrawTicket(container: Container, event: AcceptedBooking): Promise<void> {
  const unverified = () => conflict(`${TICKET_NOT_WITHDRAWN} The ticket could not be verified. Check it in Products.`);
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
      await requireUnsold(container, ticket, TICKET_NOT_WITHDRAWN);
      await container.resolve(Modules.INVENTORY).updateInventoryLevels([{ inventory_item_id: ticket.itemId, location_id: ticket.locationId, stocked_quantity: 0 }]);
    });
    found = await readBookingTicket(container, event);
  }
  if (!found || found.stocked !== 0 || found.reserved !== 0) throw conflict(TICKET_NOT_WITHDRAWN);
  await requireUnsold(container, found, 'The booking is cancelled but its time is still reserved.');
}
