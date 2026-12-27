/**
 * Phase 4.5: cancelling a confirmed booking frees its reserved time. The template set `status: 'cancelled'` through its
 * general update, then released the event's reservations in a later step: a stop between the two left a cancelled
 * event whose time stayed blocked, and a repeat answered as if it had worked.
 *
 * Here, up to three steps, each one transaction of its own module, and success only once the last is seen:
 * 1. `cancelBooking` (chef-event) marks the booking cancelled, if it is a settled, unpaid booking whose only linked
 *    product, if any, is its own verified, unsold ticket.
 * 2. That ticket is withdrawn and read back (ticket-withdrawal.ts). The ticket decides, not the current setting.
 * 3. The scheduling module releases its reservation, chosen by exact identity: id and attempt = the booking's
 *    acceptance, owner = the booking. Never by time slot: a later booking at the same time is another owner and attempt.
 * Then the reservation is read again and must be `released`.
 *
 * A stop between the steps leaves a cancelled booking with its ticket or its time still live (`releasePending`): Admin
 * offers Finish Cancellation, the same Cancel repeated does the rest too, and the operator rollback check refuses. Release
 * is never inferred from the status. A reservation that is missing, owned by someone else or unreadable is not proof of
 * anything, so it fails closed. Acceptance of the same booking (Finish Acceptance, a repeated Accept) takes the same
 * per-attempt lock and refuses a cancelled booking.
 */
import type { ILockingModule } from '@medusajs/framework/types';
import { MedusaError, Modules } from '@medusajs/framework/utils';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { cancellationRefusal, cancellationSafetyRefusal, EVENT_CHANGED, FINISH_ACCEPTANCE_FIRST } from '../modules/chef-event/changes';
import type ChefEventModuleService from '../modules/chef-event/service';
import { SCHEDULING_MODULE } from '../modules/scheduling';
import type SchedulingModuleService from '../modules/scheduling/service';

import { attemptLock } from './attempt-lock';
import type { AcceptedBooking } from './event-ticket';
import { requireCancellableTicket, requireSettledOrders, ticketWithdrawal, withdrawTicket } from './ticket-withdrawal';

type Container = { resolve<T = any>(key: string): T };
const events = (c: Container) => c.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE);
const scheduling = (c: Container) => c.resolve<SchedulingModuleService>(SCHEDULING_MODULE);
type Booking = AcceptedBooking & { acceptedAt?: Date | string | null };
type Reservation = { id: string; owner_id: string; attempt_id: string; state: string };

export const RELEASE_UNVERIFIED =
  'The booking is cancelled, but the reservation release could not be verified. Check the booking details before scheduling another event.';
const UNKNOWN_RESERVATION = "This booking's reserved time cannot be found or does not belong to it. Nothing changed.";

// Admin, recovery and the paginated rollback check must agree on what proves a release.
function ownedState(event: Booking, row?: Reservation) {
  const id = event.acceptanceExecution;
  if (id && row?.id === id && row.owner_id === event.id && row.attempt_id === id) return row.state;
}

async function readState(container: Container, event: Booking) {
  const id = event.acceptanceExecution;
  if (!id) return undefined;
  const [row] = await scheduling(container).listReservations({ id }, { take: 1 });
  return ownedState(event, row);
}

/** Its reservation alone. A cancelled pending request was never booked. Only a verified live reservation can be finished. */
async function reservationStatus(container: Container, event: Booking & { status: string }) {
  if (event.status !== 'cancelled' || (!event.acceptanceExecution && !event.acceptedAt)) return undefined;
  if (!event.acceptedAt) return 'unverified';
  const state = await readState(container, event);
  if (state === 'released') return 'released';
  return state === 'held' || state === 'confirmed' ? 'pending' : 'unverified';
}

/** For Admin: `released` only when the time is released and the ticket, if there was one, is withdrawn. */
export async function bookingReleaseStatus(container: Container, event: Booking & { status: string }) {
  const releaseStatus = await reservationStatus(container, event);
  if (!releaseStatus) return undefined;
  const ticketStatus = await ticketWithdrawal(container, event);
  const states = [releaseStatus, ticketStatus];
  return {
    releaseStatus: states.includes('unverified') ? 'unverified' as const : states.includes('pending') ? 'pending' as const : 'released' as const,
    timeReleased: releaseStatus === 'released',
    ...(ticketStatus ? { ticketStatus } : {}),
  };
}

/** The first refusal of an already cancelled booking: it is being finished, not started, and its time may be free already. */
function requireSafeRecovery(event: Booking, timeHeld: boolean) {
  const why = cancellationSafetyRefusal(event, event.productId ?? undefined);
  if (why) throw new MedusaError(MedusaError.Types.CONFLICT, `This cancellation cannot be finished. ${why} ${timeHeld ? 'Its time is still reserved.' : 'Its time was already released.'}`);
}

/** The ticket first, then the time. Both retry commands enter here under the original attempt lock. */
async function withdrawAndRelease(container: Container, event: Booking & { status: string }) {
  const id = event.acceptanceExecution;
  const status = await reservationStatus(container, event);
  if (!id || !status || status === 'unverified') throw new MedusaError(MedusaError.Types.CONFLICT, RELEASE_UNVERIFIED);
  if (status === 'released') {
    // A completed retry is a read, not a new decision about payments made since then.
    const ticket = await ticketWithdrawal(container, event);
    if (!ticket || ticket === 'withdrawn') return true;
  }

  requireSafeRecovery(event, status === 'pending');
  await withdrawTicket(container, event, status === 'pending');
  if (status === 'released') return false;

  // Stock, payments and the booking are separate records. Check the booking again after the ticket reads,
  // including for bookings without a ticket. Never switch owner, acceptance or product during recovery.
  const { event: latest } = await events(container).readRevisedEvent(event.id);
  if (latest.status !== 'cancelled' || latest.id !== event.id || latest.acceptanceExecution !== id || latest.productId !== event.productId)
    throw new MedusaError(MedusaError.Types.CONFLICT, RELEASE_UNVERIFIED);
  requireSafeRecovery(latest, true);
  await scheduling(container).release({ id, ownerId: event.id, attemptId: id });
  if ((await readState(container, event)) !== 'released') throw new MedusaError(MedusaError.Types.CONFLICT, RELEASE_UNVERIFIED);
  return false;
}

/** Asks Stripe about cancelled ticket orders, so before the lock. A cancellation already finished is only read again. */
async function requireSettled(container: Container, event: Booking & { status: string }) {
  const release = await bookingReleaseStatus(container, event);
  if (release?.releaseStatus !== 'released') await requireSettledOrders(container, event, release?.timeReleased === undefined ? undefined : !release.timeReleased);
}

export async function cancelBooking(container: Container, input: { eventId: string; expectedRevision: string }) {
  const { event } = await events(container).readRevisedEvent(input.eventId);
  if (!event.acceptanceExecution) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, cancellationRefusal(event) ?? 'Only a confirmed booking can be cancelled here.');
  }
  await requireSettled(container, event);
  const locking: ILockingModule = container.resolve(Modules.LOCKING);
  return locking.execute(attemptLock(event.acceptanceExecution), async () => {
    const { event: current, revision } = await events(container).readRevisedEvent(input.eventId);
    let ownTicket: string | undefined;
    if (current.status !== 'cancelled') {
      // Before writing anything: the booking's own reservation must be there, confirmed (acceptance finished).
      const state = await readState(container, current);
      if (state === 'held') throw new MedusaError(MedusaError.Types.NOT_ALLOWED, FINISH_ACCEPTANCE_FIRST);
      if (state !== 'confirmed') throw new MedusaError(MedusaError.Types.NOT_ALLOWED, UNKNOWN_RESERVATION);
      if (revision !== input.expectedRevision) throw new MedusaError(MedusaError.Types.CONFLICT, EVENT_CHANGED);
      const why = cancellationRefusal(current, current.productId);
      if (why) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, why);
      ownTicket = await requireCancellableTicket(container, current);
    }
    const result = await events(container).cancelBooking({ id: input.eventId, expectedRevision: input.expectedRevision, ownTicket });
    await withdrawAndRelease(container, result.event);
    return result;
  });
}

/** Finishes a cancellation that stopped before its ticket was withdrawn or its time released (or answers that it is done). */
export async function finishCancellation(container: Container, eventId: string) {
  const { event } = await events(container).readRevisedEvent(eventId);
  if (event.status !== 'cancelled' || !event.acceptanceExecution || !event.acceptedAt)
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'There is no cancelled booking to finish here.');
  await requireSettled(container, event);
  const locking: ILockingModule = container.resolve(Modules.LOCKING);
  return locking.execute(attemptLock(event.acceptanceExecution), async () => {
    const found = await events(container).readRevisedEvent(eventId);
    const replayed = await withdrawAndRelease(container, found.event);
    return { ...found, replayed };
  });
}

/**
 * Count unresolved cancellations before downgrade: a ticket not withdrawn counts like a time not released. No row is not proof of release. Read cancelled requests
 * in pages so a missing attempt pointer on a previously accepted booking cannot hide it from the check.
 */
export async function pendingReleaseCount(container: Container): Promise<number> {
  const page = 200;
  let count = 0;
  for (let skip = 0; ; skip += page) {
    const rows = await events(container).listChefEvents(
      { status: 'cancelled' },
      { select: ['id', 'acceptanceExecution', 'acceptedAt', 'productId', 'partySize', 'totalPrice'], order: { id: 'ASC' }, skip, take: page },
    );
    const ids = rows.flatMap((event) => event.acceptanceExecution ? [event.acceptanceExecution] : []);
    const reservations = ids.length ? await scheduling(container).listReservations(
      { id: ids },
      { select: ['id', 'owner_id', 'attempt_id', 'state'], take: ids.length },
    ) : [];
    const byId = new Map(reservations.map((row) => [row.id, row]));
    for (const event of rows) {
      if (!event.acceptanceExecution && !event.acceptedAt) continue; // pending Cancel or Reject
      const row = event.acceptanceExecution ? byId.get(event.acceptanceExecution) : undefined;
      if (!event.acceptedAt || ownedState(event, row) !== 'released') count++;
      else if (![undefined, 'withdrawn'].includes(await ticketWithdrawal(container, event))) count++;
    }
    if (rows.length < page) return count;
  }
}
