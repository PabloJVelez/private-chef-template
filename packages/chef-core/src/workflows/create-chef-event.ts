import { availableSlots, requireSlot } from '../lib/availability/query';
import { createStep, createWorkflow, StepResponse, when, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import { emitEventStep } from '@medusajs/medusa/core-flows';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { replayOrConflict } from '../modules/chef-event/service';
import type { SubmissionCandidate } from '../modules/chef-event/submission';

type CreateChefEventWorkflowInput = {
  slotStart?: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'completed';
  requestedDate: string;
  requestedTime: string;
  partySize: number;
  eventType: string;
  experience_type_id?: string | null;
  templateProductId?: string;
  locationType: 'customer_location' | 'chef_location';
  locationAddress: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  notes?: string;
  attribution?: Record<string, unknown> | null;
  totalPrice?: number;
  depositPaid?: boolean;
  specialRequirements?: string;
  estimatedDuration?: number;
  /** The storefront's key for this submission: one request per key (modules/chef-event/submission.ts). */
  submission_key?: string | null;
};

/** What the customer submitted, for comparing a copy of the submission with the stored request. */
function candidateOf(input: CreateChefEventWorkflowInput, start?: string): SubmissionCandidate {
  return {
    requestedDate: start ?? input.slotStart ?? input.requestedDate,
    exactStart: Boolean(start ?? input.slotStart),
    requestedTime: input.requestedTime,
    partySize: input.partySize,
    experience_type_id: input.experience_type_id,
    templateProductId: input.templateProductId,
    locationType: input.locationType,
    locationAddress: input.locationAddress,
    firstName: input.firstName,
    lastName: input.lastName,
    email: input.email,
    phone: input.phone,
    notes: input.notes,
    specialRequirements: input.specialRequirements,
  };
}

const createChefEventStep = createStep(
  'create-chef-event-step',
  async (input: CreateChefEventWorkflowInput, { container }: { container: any }) => {
    const chefEventModuleService = container.resolve(CHEF_EVENT_MODULE);

    if (input.status !== 'pending') throw new Error('Create a pending request, then use Accept to confirm it.');
    if (!input.experience_type_id) throw new Error('Select an experience before submitting.');
    // A copy of a submission that already created its request gets that request back, even if its slot has
    // since been taken (by that very request)
    if (input.submission_key) {
      const existing = await chefEventModuleService.retrieveSubmission(input.submission_key);
      if (existing) return new StepResponse({ chefEvent: replayOrConflict(existing, candidateOf(input)), replayed: true });
    }
    let canonicalStart = input.slotStart;
    if (!canonicalStart) {
      const candidates = (
        await availableSlots(container, input.requestedDate.slice(0, 10), input.experience_type_id)
      ).slots.filter((s) => s.time === input.requestedTime);
      if (candidates.length !== 1) throw new Error('Select an unambiguous available arrival time before submitting.');
      canonicalStart = candidates[0].start;
    }
    const { slot, timezone, experience } = await requireSlot(
      container,
      input.requestedDate.slice(0, 10),
      input.experience_type_id,
      canonicalStart,
    );
    if (input.requestedTime !== slot.time) throw new Error('Arrival time does not match the selected slot.');
    const { slotStart, ...eventInput } = input;
    const data = {
      ...eventInput,
      requestedDate: new Date(slot.start),
      timeZone: timezone,
      totalPrice: input.totalPrice || 0,
      depositPaid: input.depositPaid || false,
      estimatedDuration: experience.duration_minutes,
    };
    if (input.submission_key) {
      const submitted = await chefEventModuleService.createChefEventSubmission(
        { ...data, submission_key: input.submission_key },
        candidateOf(input, slot.start),
      );
      return new StepResponse(submitted);
    }
    const created = await chefEventModuleService.createChefEvents(data);
    const chefEvent = Array.isArray(created) ? created[0] : created;

    return new StepResponse({ chefEvent, replayed: false });
  },
);

export const createChefEventWorkflow = createWorkflow(
  'create-chef-event-workflow',
  function (input: CreateChefEventWorkflowInput) {
    const { chefEvent, replayed } = createChefEventStep(input);

    // a copy of a submission notifies nobody again: its request's events were emitted when it was created
    when({ replayed }, ({ replayed }) => !replayed).then(() => {
      emitEventStep({
        eventName: 'chef-event.requested',
        data: {
          chefEventId: chefEvent.id,
        },
      }).config({ name: 'emit-chef-event-requested' });

      emitEventStep({
        eventName: 'google-calendar.sync-requested',
        data: {
          chefEventId: chefEvent.id,
          operation: 'upsert',
        },
      }).config({ name: 'emit-google-calendar-sync-requested' });
    });

    return new WorkflowResponse({
      chefEvent,
      replayed,
    });
  },
);
