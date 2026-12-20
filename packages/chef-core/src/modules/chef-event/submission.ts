/**
 * Storefront submissions: one chef-event request per `submission_key`. The storefront sends the same key with every
 * copy of one submission (a double click, a retry after a lost response, a resent form), so a copy returns the
 * request the first one created instead of creating another. A different submission under a key that is already
 * used is a conflict.
 */

import { guestAcknowledgmentQueued } from './emails';

/** A key the storefront generates per form (a UUID); anything else is refused by the route. */
export const SUBMISSION_KEY = /^[A-Za-z0-9_-]{16,128}$/;

/** The conflict's code when the request was received and the chef changed it since: submitting again would duplicate it. */
export const REQUEST_UPDATED_SINCE = 'request_updated_since';

/** The fields a customer submits that a copy of the same submission repeats exactly. */
export type SubmissionCandidate = {
  /** The arrival slot's start (ISO) when the storefront sent one; otherwise the requested date (YYYY-MM-DD). */
  requestedDate: string | Date;
  /** Set when `requestedDate` is the slot's start, not only a date. */
  exactStart: boolean;
  requestedTime: string;
  partySize: number;
  depositPaid?: boolean;
  expectedPricePerPerson?: number;
  /** The chef's choice in Admin. The storefront has none, and leaves it out. */
  acknowledgeGuest?: boolean;
  experience_type_id?: string | null;
  templateProductId?: string | null;
  locationType: string;
  locationAddress: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  notes?: string | null;
  specialRequirements?: string | null;
};

const text = (v: unknown) => (v == null ? '' : String(v).trim());
const iso = (v: string | Date) => new Date(v).toISOString();

/** The calendar date of an instant in a timezone (YYYY-MM-DD). */
function localDate(at: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

// Compare a reviewed Admin rate to the saved receipt, never to today's price.
// Storefront submissions have no client price and omit the manual deposit flag.
export function submissionMatches(existing: Record<string, any>, candidate: SubmissionCandidate): boolean {
  const sameDate = candidate.exactStart
    ? iso(existing.requestedDate) === iso(candidate.requestedDate)
    : localDate(existing.requestedDate, existing.timeZone || 'UTC') === String(candidate.requestedDate).slice(0, 10);
  return (
    sameDate &&
    text(existing.requestedTime) === text(candidate.requestedTime) &&
    Number(existing.partySize) === Number(candidate.partySize) &&
    Boolean(existing.depositPaid) === (candidate.depositPaid ?? false) &&
    (candidate.expectedPricePerPerson === undefined ||
      Math.round(Number(existing.totalPrice) * 100) === candidate.expectedPricePerPerson * candidate.partySize) &&
    (candidate.acknowledgeGuest === undefined || guestAcknowledgmentQueued(existing) === candidate.acknowledgeGuest) &&
    text(existing.experience_type_id) === text(candidate.experience_type_id) &&
    text(existing.templateProductId) === text(candidate.templateProductId) &&
    text(existing.locationType) === text(candidate.locationType) &&
    text(existing.locationAddress) === text(candidate.locationAddress) &&
    text(existing.firstName) === text(candidate.firstName) &&
    text(existing.lastName) === text(candidate.lastName) &&
    text(existing.email).toLowerCase() === text(candidate.email).toLowerCase() &&
    text(existing.phone) === text(candidate.phone) &&
    text(existing.notes) === text(candidate.notes) &&
    text(existing.specialRequirements) === text(candidate.specialRequirements)
  );
}

/**
 * What the store API answers for a submission, first or repeated: the request's id and what was booked, without
 * the customer's contact details (a copy of a submission is answered from the stored request).
 */
export function chefEventReceipt(e: Record<string, any>) {
  return {
    id: e.id,
    status: e.status,
    requestedDate: e.requestedDate,
    requestedTime: e.requestedTime,
    partySize: e.partySize,
    eventType: e.eventType,
    experience_type_id: e.experience_type_id ?? null,
    templateProductId: e.templateProductId,
    totalPrice: e.totalPrice,
    depositPaid: e.depositPaid,
    timeZone: e.timeZone,
  };
}
