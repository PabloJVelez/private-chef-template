/**
 * The template's update-chef-event and reject-chef-event workflows for a pending request, plus cancel, which the
 * template did through its status field. There is no status field here: each workflow can only do its own change.
 *
 * Each is one step around one transaction (modules/chef-event `changePendingEvent`) and has no compensation: a later
 * failure must not undo a saved change. The template's Google Calendar events are left out with the calendar itself.
 */
import { DateTime } from 'luxon';
import { MedusaError } from '@medusajs/framework/utils';
import { createStep, createWorkflow, StepResponse, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import { requireSlot } from '../lib/availability/query';
import { AvailabilityPolicyError } from '../lib/availability/policy-error';
import type { EventChanges } from '../lib/chef-event-changes';
import { acceptEvent, resumeAcceptance, type AcceptCommand } from '../lib/event-acceptance';
import { cancelBooking, finishCancellation } from '../lib/event-cancellation';
import { confirmReschedule } from '../lib/event-reschedule';
import type { RescheduleCommand } from '../lib/event-reschedule-reference';
import { menuOffer, notOffered } from '../lib/menu-offer';
import { partySizeLimits } from '../lib/party-size';
import { chefEmailSettings } from '../lib/request-emails';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { alreadyChanged, type EventFields } from '../modules/chef-event/changes';
import type ChefEventModuleService from '../modules/chef-event/service';
import { EXPERIENCE_TYPE_MODULE } from '../modules/experience-type';

const invalid = (message: string) => new MedusaError(MedusaError.Types.INVALID_DATA, message);
const events = (container: any) => container.resolve(CHEF_EVENT_MODULE) as ChefEventModuleService;

/** What else the changed fields decide, after checking them as a new request's would be. Never the price. */
async function derived(container: any, event: any, changes: EventChanges): Promise<EventFields> {
  const changed = (name: keyof EventChanges) => changes[name] !== undefined && changes[name] !== event[name];
  const newExperience = changed('experience_type_id');
  const newMenu = changed('templateProductId');
  if (newMenu && event.eventMenuId) throw invalid('The menu cannot be changed after customizing it for this event.');

  const experienceId = changes.experience_type_id ?? event.experience_type_id;
  const [experience] = experienceId
    ? await container.resolve(EXPERIENCE_TYPE_MODULE).listExperienceTypes({ id: experienceId }, { take: 1 })
    : [];
  if (newExperience && !experience?.is_active) throw invalid('Experience is not available.');
  if ((newExperience || newMenu) && experienceId) {
    const menuId = changes.templateProductId ?? event.templateProductId;
    if (!(await menuOffer(container, { menuId, experienceId, anyStatus: !newMenu })).offered) throw notOffered();
  }
  if (newExperience || changed('partySize')) {
    const { min, max, message } = partySizeLimits(experience);
    const guests = changes.partySize ?? event.partySize;
    if (guests < min || guests > max) throw invalid(message);
  }
  if (!newExperience) return {};
  // Its length and hours differ, so the arrival time already on the request has to be one it offers
  const start = DateTime.fromJSDate(new Date(event.requestedDate), { zone: event.timeZone });
  try {
    await requireSlot(container, start.toISODate()!, experienceId, start.toUTC().toISO()!, event.id);
  } catch (error) {
    if (!(error instanceof AvailabilityPolicyError) || error.reason !== 'unavailable') throw error;
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `${experience.name} is not offered at this event's date and time. Reschedule the event first, or keep the experience.`);
  }
  return { eventType: experience.name, estimatedDuration: experience.duration_minutes };
}

type UpdateInput = { id: string; expectedRevision: string; changes: EventChanges };
const updateStep = createStep('update-chef-event-step', async ({ id, expectedRevision, changes }: UpdateInput, { container }) => {
  const change = { id, expectedRevision, outcome: changes };
  const { event, revision } = await events(container).readRevisedEvent(id);
  // A repeat is answered before today's menu and availability are consulted: they may have moved on since
  if (alreadyChanged(event, revision, change)) return new StepResponse({ event, revision, replayed: true });
  const set = { ...changes, ...(await derived(container, event, changes)) };
  return new StepResponse(await events(container).changePendingEvent({ ...change, set }));
});
export const updateChefEventWorkflow = createWorkflow('update-chef-event-workflow', (input: UpdateInput) => new WorkflowResponse(updateStep(input)));

type RejectInput = { id: string; expectedRevision: string; rejectionReason: string; chefNotes?: string };
const rejectStep = createStep('reject-chef-event-step', async ({ id, expectedRevision, rejectionReason, chefNotes }: RejectInput, { container }) => {
  const outcome = { status: 'cancelled', rejectionReason, chefNotes: chefNotes || null };
  // With email off the rejection is recorded and nothing is queued: turning email on later sends nothing for it
  const emailGuestRejection = chefEmailSettings(container as any) !== null;
  return new StepResponse(await events(container).changePendingEvent({ id, expectedRevision, outcome, set: outcome, emailGuestRejection }));
});
export const rejectChefEventWorkflow = createWorkflow('reject-chef-event-workflow', (input: RejectInput) => new WorkflowResponse(rejectStep(input)));

type CancelInput = { id: string; expectedRevision: string };
const cancelStep = createStep('cancel-chef-event-step', async ({ id, expectedRevision }: CancelInput, { container }) =>
  // No reason is what tells a cancellation from a rejection. Like the template's, it sends nothing.
  new StepResponse(await events(container).changePendingEvent({
    id, expectedRevision, outcome: { status: 'cancelled', rejectionReason: null }, set: { status: 'cancelled' },
  })));
export const cancelChefEventWorkflow = createWorkflow('cancel-chef-event-workflow', (input: CancelInput) => new WorkflowResponse(cancelStep(input)));

const rescheduleStep = createStep('edit-pending-event-schedule', async (input: RescheduleCommand, { container }) =>
  new StepResponse(await confirmReschedule(container, input)));
export const editPendingEventScheduleWorkflow = createWorkflow('edit-pending-event-schedule', (input: RescheduleCommand) => new WorkflowResponse(rescheduleStep(input)));

/**
 * Accepting a pending request (lib/event-acceptance.ts). One step and no compensation: each part of an acceptance is
 * saved as it happens, and running the same acceptance again continues it. Undoing is never guessed: only a time
 * claim refused outright returns the request to pending.
 */
const acceptStep = createStep('accept-chef-event-step', async (input: AcceptCommand, { container }) =>
  new StepResponse(await acceptEvent(container, input)));
export const acceptChefEventWorkflow = createWorkflow('accept-chef-event-workflow', (input: AcceptCommand) => new WorkflowResponse(acceptStep(input)));

const resumeAcceptanceStep = createStep('resume-chef-event-acceptance-step', async ({ id }: { id: string }, { container }) =>
  new StepResponse(await resumeAcceptance(container, id)));
export const resumeChefEventAcceptanceWorkflow = createWorkflow('resume-chef-event-acceptance-workflow', (input: { id: string }) =>
  new WorkflowResponse(resumeAcceptanceStep(input)));

// Phase 4.5: cancelling a confirmed booking frees its time (lib/event-cancellation.ts). One step each, no compensation:
// a stop part-way is finished by running it again.
const cancelBookingStep = createStep('cancel-chef-event-booking-step', async (input: { eventId: string; expectedRevision: string }, { container }) =>
  new StepResponse(await cancelBooking(container, input)));
export const cancelChefEventBookingWorkflow = createWorkflow('cancel-chef-event-booking-workflow', (input: { eventId: string; expectedRevision: string }) =>
  new WorkflowResponse(cancelBookingStep(input)));

const finishCancellationStep = createStep('finish-chef-event-cancellation-step', async ({ id }: { id: string }, { container }) =>
  new StepResponse(await finishCancellation(container, id)));
export const finishChefEventCancellationWorkflow = createWorkflow('finish-chef-event-cancellation-workflow', (input: { id: string }) =>
  new WorkflowResponse(finishCancellationStep(input)));
