import { MedusaError } from '@medusajs/framework/utils';
import { MENU_MODULE } from '../modules/menu';
import { STOREFRONT_VISIBLE_MENU_STATUSES } from '../modules/menu/constants';
import { chefEmailSettings } from '../lib/request-emails';
import type { RequestEmail } from '../modules/chef-event/emails';
import { partySizeLimits } from '../lib/party-size';
import { availableSlots, requireSlot } from '../lib/availability/query';
import { createStep, createWorkflow, StepResponse, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { replayOrConflict } from '../modules/chef-event/service';
import type { SubmissionCandidate } from '../modules/chef-event/submission';

export const MENU_OPTION_UNAVAILABLE = 'menu_option_unavailable';
export const PARTY_SIZE_UNAVAILABLE = 'party_size_unavailable';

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
  depositPaid?: boolean;
  /** Required by Admin, not supplied by the public store. Compare only, never persist as input. */
  expectedPricePerPerson?: number;
  specialRequirements?: string;
  estimatedDuration?: number;
  /** The storefront's key for this submission: one request per key (modules/chef-event/submission.ts). */
  submission_key?: string | null;
  /** Entered by the chef in Admin: the chef and the calendar do not have to be told about it. */
  withoutNotifications?: boolean;
  /** Admin only: whether the chef chose to email the guest an acknowledgment. The storefront always sends it. */
  acknowledgeGuest?: boolean;
};

/** What the customer submitted, for comparing a copy of the submission with the stored request. */
function candidateOf(input: CreateChefEventWorkflowInput, start?: string): SubmissionCandidate {
  return {
    requestedDate: start ?? input.slotStart ?? input.requestedDate,
    exactStart: Boolean(start ?? input.slotStart),
    requestedTime: input.requestedTime,
    partySize: input.partySize,
    depositPaid: input.depositPaid ?? false,
    expectedPricePerPerson: input.expectedPricePerPerson,
    acknowledgeGuest: input.acknowledgeGuest,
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

/** Who this request emails, decided once, when it is recorded. Nobody while the store's email is off. */
function emailsFor(container: any, input: CreateChefEventWorkflowInput): RequestEmail[] {
  const settings = chefEmailSettings(container);
  const guest: RequestEmail = { kind: 'guest', to: input.email };
  if (input.withoutNotifications) {
    if (!input.acknowledgeGuest) return [];
    // Never record a choice that cannot be carried out
    if (!settings) throw invalid('Email is off for this store, so the guest cannot be sent an acknowledgment. Clear that option and try again.');
    return [guest];
  }
  if (!settings) return [];
  if (!settings.recipients.length) container.resolve('logger').warn('No address is configured to hear about new requests');
  return [{ ...guest, guestSubmitted: true }, ...settings.recipients.map((to): RequestEmail => ({ kind: 'chef', to }))];
}

const invalid = (message: string) => new MedusaError(MedusaError.Types.INVALID_DATA, message);

const createChefEventStep = createStep(
  'create-chef-event-step',
  async (input: CreateChefEventWorkflowInput, { container }: { container: any }) => {
    const chefEventModuleService = container.resolve(CHEF_EVENT_MODULE);

    if (input.status !== 'pending') throw invalid('Only a pending request can be created.');
    if (!input.experience_type_id) throw invalid('Select an experience before submitting.');
    // A copy of a submission that already created its request gets that request back, even if its slot has
    // since been taken (by that very request)
    if (input.submission_key) {
      const existing = await chefEventModuleService.retrieveSubmission(input.submission_key);
      if (existing) return new StepResponse({ chefEvent: replayOrConflict(existing, candidateOf(input)), replayed: true });
    }
    // A retry returns the original receipt above. Only new submissions use today's menu and price policy.
    if (!input.templateProductId) throw invalid('Select a menu before submitting.');
    const menus = container.resolve(MENU_MODULE);
    const [menu] = await menus.listMenus(
      { id: input.templateProductId, status: { $in: STOREFRONT_VISIBLE_MENU_STATUSES } },
      { take: 1 },
    );
    if (!menu) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'This menu is no longer available. Choose another menu.', MENU_OPTION_UNAVAILABLE);
    }
    const [price] = await menus.listMenuExperiencePrices({
      menu_id: menu.id,
      experience_type_id: input.experience_type_id,
    });
    const cents = Number(price?.price_per_person ?? 0);
    if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('The configured price could not be read');
    // Replays have already returned above. Never silently replace a reviewed rate, including
    // a switch between an explicit quote and a fixed price, on a new Admin submission.
    if (input.expectedPricePerPerson !== undefined && input.expectedPricePerPerson !== cents) {
      throw new MedusaError(MedusaError.Types.CONFLICT, 'The menu price changed. Review the updated total before submitting again.');
    }
    if (cents === 0 && menu.allow_tbd_pricing !== true) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        'This experience is not available for this menu. Choose a different menu or experience.',
        MENU_OPTION_UNAVAILABLE,
      );
    }

    let canonicalStart = input.slotStart;
    if (!canonicalStart) {
      const candidates = (
        await availableSlots(container, input.requestedDate.slice(0, 10), input.experience_type_id)
      ).slots.filter((s) => s.time === input.requestedTime);
      if (candidates.length !== 1) throw invalid('Select an available arrival time before submitting.');
      canonicalStart = candidates[0].start;
    }
    const { slot, timezone, experience } = await requireSlot(
      container,
      input.requestedDate.slice(0, 10),
      input.experience_type_id,
      canonicalStart,
    );
    if (input.requestedTime !== slot.time) throw invalid('Arrival time does not match the selected slot.');
    const { min, max, message } = partySizeLimits(experience);
    if (!Number.isInteger(input.partySize) || input.partySize < min || input.partySize > max) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, message, PARTY_SIZE_UNAVAILABLE);
    }
    const { slotStart, withoutNotifications, expectedPricePerPerson, acknowledgeGuest, ...eventInput } = input;
    const notify = !withoutNotifications;
    const emails = emailsFor(container, input);
    const data = {
      ...eventInput,
      requestedDate: new Date(slot.start),
      timeZone: timezone,
      totalPrice: (cents * input.partySize) / 100,
      depositPaid: input.depositPaid || false,
      estimatedDuration: experience.duration_minutes,
    };
    if (input.submission_key) {
      const submitted = await chefEventModuleService.createChefEventSubmission(
        { ...data, submission_key: input.submission_key },
        candidateOf(input, slot.start),
        notify,
        emails,
      );
      return new StepResponse(submitted);
    }
    const chefEvent = await chefEventModuleService.createChefEventRequest(data, notify, emails);

    return new StepResponse({ chefEvent, replayed: false });
  },
);

export const createChefEventWorkflow = createWorkflow(
  'create-chef-event-workflow',
  function (input: CreateChefEventWorkflowInput) {
    // The request and its notifications are recorded together inside the step (createChefEventRequest), so a
    // crash after the write cannot lose them and a failure before it leaves neither. A copy of a submission
    // (replayed) records nothing. A request the chef enters in Admin records at most the guest's acknowledgment.
    const { chefEvent, replayed } = createChefEventStep(input);

    return new WorkflowResponse({
      chefEvent,
      replayed,
    });
  },
);
