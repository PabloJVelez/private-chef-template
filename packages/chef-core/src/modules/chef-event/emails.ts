/** One email a new request sends: the guest's acknowledgment, or the alert to one of the chef's addresses. */
export type RequestEmail = { kind: 'guest' | 'chef'; to: string };

/** One event per email, so each recipient is retried, and fails, alone (subscribers/chef-event-email.ts). */
export const REQUEST_EMAIL_EVENT = 'chef-event.email-requested';
/** With the event bus's doubling delay, about half an hour of retries: an email API can be down for minutes. */
export const REQUEST_EMAIL_ATTEMPTS = 12;

/** The `emailHistory` entry that says the guest's acknowledgment was queued with the request (not that it arrived). */
export const GUEST_ACKNOWLEDGMENT = 'request_acknowledgment';
export const guestAcknowledgmentQueued = (chefEvent: Record<string, any>): boolean =>
  Array.isArray(chefEvent.emailHistory) && chefEvent.emailHistory.some((e: any) => e?.type === GUEST_ACKNOWLEDGMENT);
