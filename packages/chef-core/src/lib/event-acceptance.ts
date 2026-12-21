/**
 * Accepting a pending request: the template's accept-chef-event workflow, without its ticket product (not decided yet,
 * see BTS-34), its Google Calendar sync and its PostgreSQL-only statements.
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
 */
import { createHash } from 'node:crypto';
import { MedusaError } from '@medusajs/framework/utils';
import { ACCEPTANCE_POLICY_MESSAGES } from './acceptance-messages';
import { requireSlot } from './availability/query';
import { AvailabilityPolicyError } from './availability/policy-error';
import { currentArrival } from './event-reschedule';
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

export type AcceptCommand = {
  eventId: string;
  actorId: string;
  /** Made by the browser for one Accept click, and sent again with every retry of it. */
  requestKey: string;
  expectedRevision: string;
  /** The total the chef saw and is confirming, in dollars. */
  expectedTotalPrice: number;
  chefNotes?: string;
  emailGuest: boolean;
};

export const attemptIdOf = (eventId: string, actorId: string, requestKey: string) =>
  'accept_' + createHash('sha256').update(JSON.stringify([eventId, actorId, requestKey])).digest('hex').slice(0, 40);

/** What the attempt binds: a retry with the same key and anything different is refused. */
const bodyOf = (command: AcceptCommand) => ({
  expectedRevision: command.expectedRevision,
  expectedTotalPrice: command.expectedTotalPrice,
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
  const arrival = currentArrival(event);
  let found;
  try {
    found = await requireSlot(container as any, arrival.date, event.experience_type_id, arrival.instant, event.id);
  } catch (error) {
    if (error instanceof AvailabilityPolicyError && error.reason === 'unavailable')
      refuse('That arrival time is no longer available. Nothing was accepted. Reschedule the request or reject it.');
    throw error;
  }
  const { slot, experience, timezone } = found;
  if (timezone !== event.timeZone || slot.time !== event.requestedTime) refuse(ACCEPTANCE_POLICY_MESSAGES.changedTimezone);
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
  if (!existing) {
    const { event, revision } = await events(container).readRevisedEvent(command.eventId);
    const claim = await eligibleInterval(container, event, revision, command);
    await events(container).beginAcceptance({
      attemptId,
      eventId: command.eventId,
      expectedRevision: command.expectedRevision,
      actorId: command.actorId,
      requestKey: command.requestKey,
      body: bodyOf(command),
      ...claim,
    });
  } else if (existing.event_id !== command.eventId || existing.actor_id !== command.actorId ||
    JSON.stringify(typeof existing.input === 'string' ? JSON.parse(existing.input) : existing.input) !== JSON.stringify(bodyOf(command))) {
    throw new MedusaError(MedusaError.Types.CONFLICT, 'This request key was already used for a different acceptance. Reload the event and accept again.');
  }
  return continueAttempt(container, command.eventId, attemptId, !existing);
}

/** Continues the acceptance a request is in the middle of, whoever started it (another tab, a lost answer). */
export async function resumeAcceptance(container: Container, eventId: string) {
  const { event } = await events(container).readRevisedEvent(eventId);
  if (!event.acceptanceExecution) {
    if (event.status === 'pending') refuse('This request is not being accepted. Nothing was changed.');
    refuse('Only a pending request can be accepted.');
  }
  return continueAttempt(container, eventId, event.acceptanceExecution, false);
}

async function continueAttempt(container: Container, eventId: string, attemptId: string, started: boolean) {
  const [attempt] = await events(container).listAcceptanceAttempts({ id: attemptId, event_id: eventId }, { take: 1 });
  if (!attempt) refuse('This acceptance no longer exists. Reload the event.');
  if (attempt.state === 'aborted') throw new MedusaError(MedusaError.Types.CONFLICT, ACCEPTANCE_ENDED);
  const owner = { id: attemptId, ownerId: eventId, attemptId };
  if (attempt.state === 'active') {
    const event = await events(container).retrieveChefEvent(eventId);
    if (event.status === 'pending' && event.acceptanceToken === attemptId) {
      try {
        await scheduling(container).acquire({
          ...owner,
          start: new Date(event.occupiedStart!).toISOString(),
          end: new Date(event.occupiedEnd!).toISOString(),
        });
      } catch (error) {
        // Refused in the same statement that would have written it: certainly not reserved, so safe to undo.
        // Any other failure leaves the attempt as it is, to be run again.
        if (!(error instanceof ReservationOverlapError)) throw error;
        await events(container).abortAcceptance({ attemptId, eventId });
        throw new MedusaError(MedusaError.Types.CONFLICT, TIME_TAKEN);
      }
    }
    const input = typeof attempt.input === 'string' ? JSON.parse(attempt.input) : attempt.input;
    await events(container).finishAcceptance({
      attemptId,
      eventId,
      acceptedBy: attempt.actor_id,
      chefNotes: input.chefNotes,
      // What the chef chose, and only while the store's email is on: with it off, nothing is queued to send later
      emailGuest: input.emailGuest === true && chefEmailSettings(container as any) !== null,
    });
  }
  // A held reservation already protects the time: confirming it records that the event is booked
  await scheduling(container).confirm(owner);
  const { event, revision } = await events(container).readRevisedEvent(eventId);
  return { event, revision, replayed: !started };
}
