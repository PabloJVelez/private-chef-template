/** One email a new request sends: the guest's acknowledgment, or the alert to one of the chef's addresses. */
export type RequestEmail =
  | { kind: 'chef'; to: string }
  // Only the storefront sets this. Unknown origin (including already queued messages) is private.
  | { kind: 'guest'; to: string; guestSubmitted?: true };

/** One event per email, so each recipient is retried, and fails, alone (subscribers/chef-event-email.ts). */
export const REQUEST_EMAIL_EVENT = 'chef-event.email-requested';
/** With the event bus's doubling delay, about half an hour of retries: an email API can be down for minutes. */
export const REQUEST_EMAIL_ATTEMPTS = 12;

/** The `emailHistory` entry that says the guest's acknowledgment was queued with the request (not that it arrived). */
export const GUEST_ACKNOWLEDGMENT = 'request_acknowledgment';
export const guestAcknowledgmentQueued = (chefEvent: Record<string, any>): boolean =>
  Array.isArray(chefEvent.emailHistory) && chefEvent.emailHistory.some((e: any) => e?.type === GUEST_ACKNOWLEDGMENT);

/**
 * The guest's rejection notice. Its own event name, not another `kind` of the one above: a build from before it has no
 * handler for this name, where it would have read an unknown kind as the chef's alert, private fields included.
 */
export const REJECTION_EMAIL_EVENT = 'chef-event.rejection-email-requested';
/** The `emailHistory` entry that says the rejection email was queued with the rejection (not that it arrived). */
export const REJECTION_NOTICE = 'rejection_notice';
export const rejectionEmailQueued = (chefEvent: Record<string, any>): boolean =>
  Array.isArray(chefEvent.emailHistory) && chefEvent.emailHistory.some((e: any) => e?.type === REJECTION_NOTICE);

/**
 * The guest's notice that the chef accepted the request. Its own event name, like the rejection's: a build from before
 * it has no handler for it, and drops it instead of reading it as another kind of email.
 */
export const ACCEPTANCE_EMAIL_EVENT = 'chef-event.acceptance-email-requested';
/** The `emailHistory` entry that says the acceptance notice was queued with the acceptance (not that it arrived). */
export const ACCEPTANCE_NOTICE = 'acceptance_notice';
export const acceptanceEmailQueued = (chefEvent: Record<string, any>): boolean =>
  Array.isArray(chefEvent.emailHistory) && chefEvent.emailHistory.some((e: any) => e?.type === ACCEPTANCE_NOTICE);
