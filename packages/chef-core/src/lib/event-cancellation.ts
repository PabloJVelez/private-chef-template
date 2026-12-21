/**
 * Phase 4.5: cancelling a confirmed booking frees its reserved time. The template set `status: 'cancelled'` through its
 * general update, then released the event's reservations in a later step: a stop between the two left a cancelled
 * event whose time stayed blocked, and a repeat answered as if it had worked.
 *
 * Here, two steps, each one transaction of its own module, and success only once the second is seen:
 * 1. `cancelBooking` (chef-event) marks the booking cancelled, if it is a settled, unpaid booking.
 * 2. The scheduling module releases its reservation, chosen by exact identity: id and attempt = the booking's
 *    acceptance, owner = the booking. Never by time slot: a later booking at the same time is another owner and attempt.
 * Then the reservation is read again and must be `released`.
 *
 * A stop between the steps leaves a cancelled booking whose reservation is still live (`releasePending`): Admin offers
 * Finish Cancellation, the same Cancel repeated does the release too, and the operator rollback check refuses. Release
 * is never inferred from the status. A reservation that is missing, owned by someone else or unreadable is not proof of
 * anything, so it fails closed. Acceptance of the same booking (Finish Acceptance, a repeated Accept) takes the same
 * per-attempt lock and refuses a cancelled booking.
 */
import type { ILockingModule } from '@medusajs/framework/types';
import { MedusaError, Modules } from '@medusajs/framework/utils';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { cancellationRefusal, FINISH_ACCEPTANCE_FIRST } from '../modules/chef-event/changes';
import type ChefEventModuleService from '../modules/chef-event/service';
import { SCHEDULING_MODULE } from '../modules/scheduling';
import type SchedulingModuleService from '../modules/scheduling/service';

type Container = { resolve<T = any>(key: string): T };
const events = (c: Container) => c.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE);
const scheduling = (c: Container) => c.resolve<SchedulingModuleService>(SCHEDULING_MODULE);
const LIVE = ['held', 'confirmed'];

export const RELEASE_UNVERIFIED =
  'The booking is cancelled, but its reserved time could not be confirmed as released. The time stays blocked. Try Finish Cancellation again.';
const UNKNOWN_RESERVATION = "This booking's reserved time cannot be found or does not belong to it. Nothing changed.";

/** The lock acceptance uses for the same attempt (event-acceptance.ts): cancel and finish never interleave. */
export const attemptLock = (attemptId: string) => 'chef-accept:' + attemptId;

/** The booking's own reservation, by exact identity, or undefined. */
async function ownReservation(container: Container, event: any) {
  const id = event.acceptanceExecution as string;
  const [row] = await scheduling(container).listReservations({ id }, { take: 1 });
  if (!row) return undefined;
  if (row.owner_id !== event.id || row.attempt_id !== id) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, UNKNOWN_RESERVATION);
  return row;
}

/** True when a cancelled booking's own reservation is still live: its time is still blocked. Throws if unreadable. */
export async function releasePending(container: Container, event: any): Promise<boolean> {
  if (event.status !== 'cancelled' || !event.acceptanceExecution) return false;
  const row = await ownReservation(container, event);
  return !!row && LIVE.includes(row.state);
}

/** Releases a cancelled booking's own reservation and reads it back: success only when it is seen released. */
async function releaseAndVerify(container: Container, event: any) {
  const id = event.acceptanceExecution as string;
  const row = await ownReservation(container, event);
  if (!row) throw new MedusaError(MedusaError.Types.CONFLICT, RELEASE_UNVERIFIED);
  if (row.state !== 'released') await scheduling(container).release({ id, ownerId: event.id, attemptId: id });
  const after = await ownReservation(container, event);
  if (after?.state !== 'released') throw new MedusaError(MedusaError.Types.CONFLICT, RELEASE_UNVERIFIED);
}

export async function cancelBooking(container: Container, input: { eventId: string; expectedRevision: string }) {
  const { event } = await events(container).readRevisedEvent(input.eventId);
  if (!event.acceptanceExecution) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, cancellationRefusal(event) ?? 'Only a confirmed booking can be cancelled here.');
  }
  const locking: ILockingModule = container.resolve(Modules.LOCKING);
  return locking.execute(attemptLock(event.acceptanceExecution), async () => {
    const { event: current } = await events(container).readRevisedEvent(input.eventId);
    if (current.status !== 'cancelled') {
      // Before writing anything: the booking's own reservation must be there, confirmed (acceptance finished).
      const row = await ownReservation(container, current);
      if (!row) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, UNKNOWN_RESERVATION);
      if (row.state === 'held') throw new MedusaError(MedusaError.Types.NOT_ALLOWED, FINISH_ACCEPTANCE_FIRST);
      if (row.state !== 'confirmed') throw new MedusaError(MedusaError.Types.NOT_ALLOWED, UNKNOWN_RESERVATION);
    }
    const result = await events(container).cancelBooking({ id: input.eventId, expectedRevision: input.expectedRevision });
    await releaseAndVerify(container, result.event);
    return result;
  });
}

/** Finishes a cancellation that stopped before its time was released (or answers that it is done). */
export async function finishCancellation(container: Container, eventId: string) {
  const { event } = await events(container).readRevisedEvent(eventId);
  if (event.status !== 'cancelled' || !event.acceptanceExecution || !event.acceptedAt)
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'There is no cancelled booking to finish here.');
  const locking: ILockingModule = container.resolve(Modules.LOCKING);
  return locking.execute(attemptLock(event.acceptanceExecution), async () => {
    const found = await events(container).readRevisedEvent(eventId);
    const wasPending = await releasePending(container, found.event);
    await releaseAndVerify(container, found.event);
    return { ...found, replayed: !wasPending };
  });
}

/**
 * Cancelled bookings whose time is still blocked, for the operator rollback check: an older build would never release
 * them. Reads every cancelled booking (one store is small); throws if anything is unreadable.
 */
export async function pendingReleaseCount(container: Container): Promise<number> {
  const page = 200;
  let count = 0;
  for (let skip = 0; ; skip += page) {
    const rows = await events(container).listChefEvents(
      { status: 'cancelled', acceptanceExecution: { $ne: null } } as any,
      { select: ['id', 'acceptanceExecution'], order: { id: 'ASC' }, skip, take: page },
    );
    if (rows.length) {
      // Any live row under a cancelled booking's acceptance id counts, whoever it claims to belong to: fail closed.
      const live = await scheduling(container).listReservations(
        { id: rows.map((r: any) => r.acceptanceExecution), state: LIVE } as any,
        { select: ['id'], take: rows.length },
      );
      count += live.length;
    }
    if (rows.length < page) return count;
  }
}
