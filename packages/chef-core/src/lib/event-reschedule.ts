/**
 * Moving a pending request to another offered time: preview, confirm and recover, from
 * apps/medusa/src/lib/private-event-schedule/command.ts. The rules are the template's. The receipt is the request
 * itself (modules/chef-event/changes.ts), and the new time is a slot the storefront offers too.
 */
import { DateTime } from 'luxon';
import { MedusaError } from '@medusajs/framework/utils';
import { requireSlot } from './availability/query';
import { isValidIanaZone } from './chef-event-wall-clock';
import { signPreview, type RescheduleCommand } from './event-reschedule-reference';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { alreadyChanged, isChangeable } from '../modules/chef-event/changes';
import type ChefEventModuleService from '../modules/chef-event/service';
import { SCHEDULING_MODULE } from '../modules/scheduling';
import type SchedulingModuleService from '../modules/scheduling/service';

type Container = { resolve: (key: string) => any };
const events = (container: Container) => container.resolve(CHEF_EVENT_MODULE) as ChefEventModuleService;
const refuse = (message: string): never => {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message);
};

/** The request's own arrival, refusing an old one whose stored date and time disagree. */
export function currentArrival(event: any) {
  if (!event.timeZone || !isValidIanaZone(event.timeZone)) refuse('This event has no valid time zone, so it cannot be rescheduled.');
  const local = DateTime.fromJSDate(new Date(event.requestedDate), { zone: event.timeZone });
  if (!local.isValid || local.toFormat('HH:mm') !== event.requestedTime)
    refuse("This event's stored date and arrival time disagree, so it cannot be rescheduled.");
  return { date: local.toISODate()!, time: event.requestedTime as string, timezone: event.timeZone as string, instant: local.toUTC().toISO()! };
}

/** The offered slot for a new arrival, under today's availability. */
async function offeredSlot(container: Container, event: any, date: string, start: string) {
  if (!isChangeable(event)) refuse('Only a pending request can be changed.');
  if (!event.experience_type_id) refuse('Choose a catalog experience for this event and save it before rescheduling.');
  if (await (container.resolve(SCHEDULING_MODULE) as SchedulingModuleService).hasActiveReservationForOwner(event.id))
    refuse('This event has protected time. It cannot be rescheduled here.');
  const { slot, timezone } = await requireSlot(container as any, date, event.experience_type_id, start, event.id);
  if (timezone !== event.timeZone) refuse("This event's time zone differs from Settings > Availability, so it cannot be rescheduled.");
  return slot;
}

export async function previewReschedule(
  container: Container,
  actorId: string,
  input: { eventId: string; date: string; slotStart: string },
  secret: string,
) {
  const { event, revision } = await events(container).readRevisedEvent(input.eventId);
  const current = currentArrival(event);
  const slot = await offeredSlot(container, event, input.date, input.slotStart);
  if (slot.start === new Date(event.requestedDate).toISOString()) refuse('The event is already at this time.');
  const proposed = { date: input.date, time: slot.time, timezone: current.timezone, instant: slot.start };
  const { reference, expiresAt } = signPreview({ actorId, eventId: event.id, expectedRevision: revision, ...proposed }, secret);
  return { reference, expiresAt: new Date(expiresAt).toISOString(), eventId: event.id, current, proposed, reserved: false };
}

const changeOf = ({ eventId: id, expectedRevision, instant, time }: RescheduleCommand) => ({
  id,
  expectedRevision,
  outcome: { requestedDate: instant, requestedTime: time },
});

/** Saves a reviewed preview once. A repeat returns the request, and only a preview that was not saved can expire. */
export async function confirmReschedule(container: Container, command: RescheduleCommand) {
  const change = changeOf(command);
  const { event, revision } = await events(container).readRevisedEvent(command.eventId);
  if (alreadyChanged(event, revision, change)) return { event, revision, replayed: true };
  if (Date.now() >= command.expiresAt) refuse('This preview expired. Nothing was changed. Preview the new time again.');
  await offeredSlot(container, event, command.date, command.instant);
  return events(container).changePendingEvent({ ...change, set: { requestedDate: new Date(command.instant), requestedTime: command.time } });
}

/** Whether a confirmation whose answer was lost was saved. Reads only. */
export async function recoverReschedule(container: Container, command: RescheduleCommand) {
  const { event, revision } = await events(container).readRevisedEvent(command.eventId);
  // The first move may have succeeded and been superseded. The current row cannot prove its history.
  const conflict = 'This request changed since the preview. We cannot verify the earlier move. Check the current time before rescheduling.';
  return { event, revision, saved: alreadyChanged(event, revision, changeOf(command), conflict) };
}
