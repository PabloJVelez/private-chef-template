/**
 * Accepting a pending request: the template's accept-chef-event workflow, without its Google Calendar sync and its PostgreSQL-only statements. The ticket product is optional and off by default (event-ticket.ts).
 *
 * The guarantee: a pending request holds no time. Accepting one claims its whole occupied interval (buffers included)
 * as a reservation, and the claim is refused when it overlaps any other held or confirmed reservation
 * (modules/scheduling `acquire`, one statement). So of two requests for overlapping times, one is accepted and the
 * other stays pending, whatever the timing, retries or restarts.
 *
 * One acceptance is one attempt, named by the chef, the request and a key the browser makes for that click. The same
 * attempt can be run again any number of times (a lost answer, a restart part-way): each step finds what the last run
 * did and continues. Stopped part-way, the request shows as being accepted until the attempt is run again
 * (`resumeAcceptance`): either it is confirmed, or its time was taken and it returns to pending.
 *
 * With tickets on, the draft ticket is made while the time is held and before the booking is confirmed, and the booking
 * is confirmed and linked to it in one write. From the hold on, a failure never frees the time or undoes the ticket.
 */
import { createHash } from 'node:crypto';
import type { ILockingModule } from '@medusajs/framework/types';
import { MedusaError, Modules } from '@medusajs/framework/utils';
import { ACCEPTANCE_POLICY_MESSAGES, GOOGLE_CONFLICT, GOOGLE_STOPPED, GOOGLE_UNVERIFIED } from './acceptance-messages';
import { googleCheck, googleFingerprint, requireSlot, type GoogleVerdict } from './availability/query';
import { AvailabilityPolicyError } from './availability/policy-error';
import { currentArrival } from './event-reschedule';
import { attemptLock } from './attempt-lock';
import { ensureTicket, publishTicket, ticketPrice, ticketsEnabled, ticketStarted, TICKET_UNVERIFIED } from './event-ticket';
import { chefEmailSettings } from './request-emails';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { EVENT_CHANGED, isChangeable } from '../modules/chef-event/changes';
import type ChefEventModuleService from '../modules/chef-event/service';
import { SCHEDULING_MODULE } from '../modules/scheduling';
import { ReservationOverlapError } from '../modules/scheduling/service';
import type SchedulingModuleService from '../modules/scheduling/service';

type Container = { resolve: (key: string) => any };
const events = (container: Container) => container.resolve(CHEF_EVENT_MODULE) as ChefEventModuleService;
const scheduling = (container: Container) => container.resolve(SCHEDULING_MODULE) as SchedulingModuleService;
const refuse = (message: string): never => {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message);
};

export const TIME_TAKEN =
  'That time is no longer free: another accepted event overlaps it. Nothing was accepted and the request is still pending. Reschedule it or reject it.';
export const ACCEPTANCE_ENDED =
  'This acceptance did not go through, and the request is still pending. Review it and accept again.';

export const BOOKING_CANCELLED = 'This booking was cancelled. Check the booking details for the reservation status.';

export type AcceptCommand = {
  eventId: string;
  actorId: string;
  /** Made by the browser for one Accept click, and sent again with every retry of it. */
  requestKey: string;
  expectedRevision: string;
  /** The total the chef saw and is confirming, in dollars. */
  expectedTotalPrice: number;
  /** Older clients reviewed only the duration stored on the request. */
  expectedDurationMinutes?: number;
  expectedTicketsEnabled?: boolean;
  chefNotes?: string;
  emailGuest: boolean;
};

export const attemptIdOf = (eventId: string, actorId: string, requestKey: string) =>
  'accept_' + createHash('sha256').update(JSON.stringify([eventId, actorId, requestKey])).digest('hex').slice(0, 40);

/** What the attempt binds: a retry with the same key and anything different is refused. */
const bodyOf = (command: AcceptCommand) => ({
  expectedRevision: command.expectedRevision,
  expectedTotalPrice: command.expectedTotalPrice,
  expectedDurationMinutes: command.expectedDurationMinutes,
  expectedTicketsEnabled: command.expectedTicketsEnabled,
  chefNotes: command.chefNotes ?? null,
  emailGuest: command.emailGuest,
});

/** Today's checks, as for a new request at this time, plus the total the chef saw. Writes nothing. */
async function eligibleInterval(container: Container, event: any, revision: string, command: AcceptCommand) {
  if (revision !== command.expectedRevision) throw new MedusaError(MedusaError.Types.CONFLICT, EVENT_CHANGED);
  if (!isChangeable(event)) refuse('Only a pending request can be accepted.');
  if (!event.experience_type_id) refuse(ACCEPTANCE_POLICY_MESSAGES.missingExperience);
  const total = Number(event.totalPrice);
  if (!(total > 0)) refuse('This request has no total yet. Set the total before accepting it.');
  if (Math.round(total * 100) !== Math.round(command.expectedTotalPrice * 100))
    throw new MedusaError(MedusaError.Types.CONFLICT, EVENT_CHANGED);
  // An older client cannot have reviewed a ticket. Check only NEW attempts: a retry replays the stored decision.
  if ((command.expectedTicketsEnabled ?? false) !== ticketsEnabled(container))
    throw new MedusaError(MedusaError.Types.CONFLICT, 'The ticket setting changed. Nothing was accepted. Close and reopen Accept to review the current setting.');
  if (command.expectedTicketsEnabled && !ticketPrice(event.totalPrice, event.partySize))
    refuse('The total is less than one cent per guest, so tickets cannot be made for it. Change the total before accepting.');
  try {
    return await reviewedInterval(container, event, command.expectedDurationMinutes ?? event.estimatedDuration);
  } catch (error) {
    if (error instanceof AvailabilityPolicyError && error.reason === 'unavailable')
      refuse('That arrival time is no longer available. Nothing was accepted. Reschedule the request or reject it.');
    if (error instanceof ScheduleChanged) throw new MedusaError(MedusaError.Types.CONFLICT, error.message);
    throw error;
  }
}

class ScheduleChanged extends Error {}
/** A Google Calendar result that stops an acceptance before it claims time. */
class GoogleRefusal extends Error {}

/** Google before the first claim, outside any lock or transaction. A known conflict refuses; unknown is not free. */
async function checkGoogle(container: Container, eventId: string, interval: { start: string; end: string }) {
  return googleCheck(container as any, { eventId, start: interval.start, end: interval.end });
}

/** For a retry or Finish Acceptance: the Google check an attempt still needs, if it has not claimed time yet. */
async function pendingClaimCheck(container: Container, eventId: string, attemptId: string): Promise<GoogleVerdict | undefined> {
  const event = await events(container).retrieveChefEvent(eventId);
  if (event.status !== 'pending' || event.acceptanceToken !== attemptId || !event.occupiedStart || !event.occupiedEnd) return undefined;
  const [held] = await scheduling(container).listReservations({ id: attemptId }, { take: 1 });
  if (held) return undefined;
  return checkGoogle(container, eventId, {
    start: new Date(event.occupiedStart).toISOString(),
    end: new Date(event.occupiedEnd).toISOString(),
  });
}

async function reviewedInterval(container: Container, event: any, reviewedMinutes: number) {
  const arrival = currentArrival(event);
  // Local only: Google is checked before the acceptance lock (googleCheck), never inside it.
  const { slot, experience, timezone } = await requireSlot(
    container as any, arrival.date, event.experience_type_id, arrival.instant, event.id, 'skip',
  );
  if (timezone !== event.timeZone || slot.time !== event.requestedTime)
    throw new ScheduleChanged(ACCEPTANCE_POLICY_MESSAGES.changedTimezone);
  if (experience.duration_minutes !== reviewedMinutes)
    throw new ScheduleChanged('The experience duration changed. Review the new duration before accepting.');
  return {
    start: slot.occupiedStart,
    end: slot.occupiedEnd,
    snapshot: {
      timezone,
      duration_minutes: experience.duration_minutes,
      preparation_minutes: experience.preparation_minutes,
      travel_minutes: experience.travel_minutes,
      cleanup_minutes: experience.cleanup_minutes,
    },
  };
}

/** Starts an acceptance, or continues the one this click already started. */
export async function acceptEvent(container: Container, command: AcceptCommand) {
  const attemptId = attemptIdOf(command.eventId, command.actorId, command.requestKey);
  const [existing] = await events(container).listAcceptanceAttempts({ id: attemptId }, { take: 1 });
  let started = false;
  let google: GoogleVerdict | undefined;
  if (!existing) {
    const { event, revision } = await events(container).readRevisedEvent(command.eventId);
    const claim = await eligibleInterval(container, event, revision, command);
    google = await checkGoogle(container, command.eventId, claim);
    // Nothing is written for either refusal: the request stays pending and the same dialog can try again.
    if (google.verdict === 'conflict') refuse(GOOGLE_CONFLICT);
    if (google.verdict === 'unverified') throw new MedusaError(MedusaError.Types.CONFLICT, GOOGLE_UNVERIFIED);
    const begun = await events(container).beginAcceptance({
      attemptId,
      eventId: command.eventId,
      expectedRevision: command.expectedRevision,
      actorId: command.actorId,
      requestKey: command.requestKey,
      body: bodyOf(command),
      ...claim,
    });
    started = begun.started;
  } else if (existing.event_id !== command.eventId || existing.actor_id !== command.actorId ||
    JSON.stringify(typeof existing.input === 'string' ? JSON.parse(existing.input) : existing.input) !== JSON.stringify(bodyOf(command))) {
    throw new MedusaError(MedusaError.Types.CONFLICT, 'This request key was already used for a different acceptance. Reload the event and accept again.');
  } else {
    google = await pendingClaimCheck(container, command.eventId, attemptId);
  }
  return continueAttempt(container, command.eventId, attemptId, started, google);
}

/** Continues the acceptance a request is in the middle of, whoever started it (another tab, a lost answer). */
export async function resumeAcceptance(container: Container, eventId: string) {
  const { event } = await events(container).readRevisedEvent(eventId);
  if (!event.acceptanceExecution) {
    if (event.status === 'pending') refuse('This request is not being accepted. Nothing was changed.');
    refuse('Only a pending request can be accepted.');
  }
  const google = await pendingClaimCheck(container, eventId, event.acceptanceExecution);
  return continueAttempt(container, eventId, event.acceptanceExecution, false, google);
}

// Serialize a retry against aborting this same attempt inside the store. The conditional
// insert, not this lock, enforces exclusion between bookings. No provider calls here.
async function continueAttempt(container: Container, eventId: string, attemptId: string, started: boolean, google?: GoogleVerdict) {
  const locking: ILockingModule = container.resolve(Modules.LOCKING);
  return locking.execute(
    attemptLock(attemptId),
    () => settleAttempt(container, eventId, attemptId, started, google),
  );
}

async function settleAttempt(container: Container, eventId: string, attemptId: string, started: boolean, google?: GoogleVerdict) {
  const [attempt] = await events(container).listAcceptanceAttempts({ id: attemptId, event_id: eventId }, { take: 1 });
  if (!attempt) refuse('This acceptance no longer exists. Reload the event.');
  if (attempt.state === 'aborted') throw new MedusaError(MedusaError.Types.CONFLICT, ACCEPTANCE_ENDED);
  // Phase 4.5: a late Finish Acceptance or repeated Accept never confirms (or re-holds) a cancelled booking's time.
  // Cancellation takes this same lock, so the two never interleave.
  if ((await events(container).retrieveChefEvent(eventId)).status === 'cancelled')
    throw new MedusaError(MedusaError.Types.CONFLICT, BOOKING_CANCELLED);
  const owner = { id: attemptId, ownerId: eventId, attemptId };
  if (attempt.state === 'active') {
    const input = typeof attempt.input === 'string' ? JSON.parse(attempt.input) : attempt.input;
    let productId: string | undefined;
    const event = await events(container).retrieveChefEvent(eventId);
    if (event.status === 'pending' && event.acceptanceToken === attemptId) {
      const schedule = scheduling(container);
      const start = new Date(event.occupiedStart!).toISOString();
      const end = new Date(event.occupiedEnd!).toISOString();
      const [held] = await schedule.listReservations({ id: attemptId }, { take: 1 });
      try {
        if (!held) {
          // A ticket is only ever made under a hold. Without one, its hold was lost: never undo or re-claim on a guess.
          if (await ticketStarted(container, eventId)) throw new MedusaError(MedusaError.Types.CONFLICT, TICKET_UNVERIFIED);
          // Before a first claim, even on restart: the request revision does not cover
          // changes to the chef's hours, buffers, duration, notice rules or time zone.
          const snapshot = event.availabilitySnapshot;
          const minutes = Number(snapshot?.duration_minutes ?? event.estimatedDuration);
          const current = await reviewedInterval(container, event, minutes);
          if (current.start !== start || current.end !== end)
            throw new ScheduleChanged('The time needed for preparation, travel or cleanup changed.');
          // The Google check made before this lock: it must exist, be clear (or off), and still match the local
          // connection and mode. Comparing reads storage only; no network call is made while the lock is held.
          if (!google || google.verdict === 'unverified' || (await googleFingerprint(container as any)) !== google.fingerprint)
            throw new GoogleRefusal(GOOGLE_STOPPED);
          if (google.verdict === 'conflict') throw new GoogleRefusal(GOOGLE_CONFLICT);
        }
        // For an existing reservation, acquire validates the exact owner, attempt and interval.
        await schedule.acquire({ ...owner, start, end });
      } catch (error) {
        // Only explicit policy failures before any hold or a refused insert can undo a claim.
        // A failed lookup/write (or an unexpected owner) is not proof that time is free.
        if (held || !(error instanceof ReservationOverlapError || error instanceof AvailabilityPolicyError || error instanceof ScheduleChanged || error instanceof GoogleRefusal))
          throw error;
        const aborted = await events(container).abortAcceptance({ attemptId, eventId });
        const message = error instanceof ReservationOverlapError
          ? TIME_TAKEN
          : error instanceof GoogleRefusal
          ? error.message
          : 'That time is no longer available as reviewed. The request is still pending. Check the schedule before accepting again.';
        throw new MedusaError(MedusaError.Types.CONFLICT, aborted ? message : EVENT_CHANGED);
      }
      // Outside the catch above: a ticket failure keeps the hold and the attempt, to be finished later.
      // A setting change must neither introduce a ticket nor lose one the chef reviewed. An older attempt
      // without a decision only has a ticket if its own draft was already started under this hold.
      if (input.expectedTicketsEnabled === true || (input.expectedTicketsEnabled === undefined && held && (await ticketStarted(container, eventId))))
        productId = await ensureTicket(container, event, attemptId);
    }
    await events(container).finishAcceptance({
      attemptId,
      eventId,
      acceptedBy: attempt.actor_id,
      chefNotes: input.chefNotes,
      // What the chef chose, and only while the store's email is on: with it off, nothing is queued to send later
      emailGuest: input.emailGuest === true && chefEmailSettings(container as any) !== null,
      productId,
    });
  }
  // A held reservation already protects the time: confirming it records that the event is booked
  await scheduling(container).confirm(owner);
  const { event, revision } = await events(container).readRevisedEvent(eventId);
  await publishTicket(container, event, attemptId);
  return { event, revision, replayed: !started };
}
