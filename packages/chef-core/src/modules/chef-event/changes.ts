/**
 * Changes to a pending request: edit, reschedule, reject and cancel. No table and no column is added.
 *
 * A change names the revision of the request the chef was looking at, and is written only while the request still has
 * that revision. The comparison and the write are one transaction (service.ts `changePendingEvent`), so:
 * - a change based on an older view never overwrites a newer one;
 * - a command repeated after a lost response cannot apply twice, as its first run moved the revision on. The repeat is
 *   answered from the request itself when it still shows that change, and is a conflict otherwise.
 *
 * This replaces the template's `chef_event_schedule_edit` receipts (PostgreSQL only, and absent from CF-Medusa stores).
 * What is given up: after a lost response AND a later change by someone else, the answer is "this changed, look again",
 * not a history of what the lost command did.
 */
import { createHash } from 'node:crypto';
import { MedusaError } from '@medusajs/framework/utils';

type Row = Record<string, any>;
export type EventFields = Record<string, unknown>;

/** Every stored value of the row, `updated_at` included: returning to earlier values is still a new revision. */
export const eventRevision = (row: Row): string =>
  createHash('sha256').update(JSON.stringify(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)))).digest('hex').slice(0, 32);

export const EVENT_CHANGED = 'This event changed after you opened it. Nothing was saved. Review the latest details and try again.';

const comparable = (value: unknown) => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'object' ? String(Number(value)) : String(value);
};
/** Whether the request already holds these values. `existing` is the module's row, not the raw one. */
export const hasValues = (existing: Row, fields: EventFields): boolean =>
  Object.entries(fields).every(([name, value]) =>
    name === 'totalPrice' ? Number(existing[name]) === Number(value)
    : name === 'requestedDate' ? new Date(existing[name]).getTime() === new Date(value as string).getTime()
    : comparable(existing[name]) === comparable(value));

/** Pending, and not touched by an acceptance, which owns the request until it is finished or cleaned up. */
export const isChangeable = (event: Row): boolean =>
  event.status === 'pending' && !event.acceptanceToken && !event.acceptanceExecution && !event.productId && !event.occupiedStart && !event.occupiedEnd;

export type PendingChange = {
  id: string;
  expectedRevision: string;
  /** What makes this command recognizable as already done. */
  outcome: EventFields;
};

/** True when the change was already made; false when it may be written now; throws when it may not. */
export function alreadyChanged(event: Row, revision: string, { expectedRevision, outcome }: PendingChange, conflict = EVENT_CHANGED): boolean {
  // A pending Cancel or Reject is "already done" only for a request that was never booked: a cancelled booking is
  // answered by its own command (event-cancellation.ts), which also has to see its time released.
  const ending = outcome.status === 'cancelled' && !event.acceptanceExecution;
  if ((ending || isChangeable(event)) && hasValues(event, outcome)) return true;
  if (revision !== expectedRevision) throw new MedusaError(MedusaError.Types.CONFLICT, conflict);
  if (!isChangeable(event)) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'Only a pending request can be changed.');
  return false;
}

export const FINISH_ACCEPTANCE_FIRST = 'This booking is still being accepted. Finish Acceptance first, then cancel it.';

/**
 * Why a booking cannot be cancelled here, or null when it can (Phase 4.5): only a confirmed, fully accepted booking
 * with nothing paid or linked. `ownTicket` is the product the caller verified as this booking's own unsold ticket
 * (lib/ticket-withdrawal.ts): any other product, and an event menu, is still refused.
 */
export function cancellationRefusal(event: Row, ownTicket?: string): string | null {
  if (event.status !== 'confirmed') return 'Only a confirmed booking can be cancelled here. Use Cancel or Reject on a pending request.';
  return cancellationSafetyRefusal(event, ownTicket);
}

/** Also applies to a cancelled booking whose stock or reservation still has to be released. */
export function cancellationSafetyRefusal(event: Row, ownTicket?: string): string | null {
  if (!event.acceptanceExecution || !event.acceptedAt) return 'This booking has no acceptance record, so its reserved time cannot be verified. Nothing changed.';
  if (event.acceptanceToken) return FINISH_ACCEPTANCE_FIRST;
  if (event.depositPaid) return 'Deposit Paid is marked on this booking. Cancelling a paid booking is not supported yet. Nothing changed.';
  if (Array.isArray(event.additionalCharges) && event.additionalCharges.some((c: any) => c?.status === 'paid' || c?.paid_order_id))
    return 'An additional charge on this booking is paid. Cancelling a paid booking is not supported yet. Nothing changed.';
  if ((event.productId && event.productId !== ownTicket) || event.eventMenuId) return 'This booking has a ticket, product or event menu linked. Cancelling it is not supported yet. Nothing changed.';
  if (!event.occupiedStart || !event.occupiedEnd) return 'This booking has no reserved time recorded, so it cannot be verified. Nothing changed.';
  return null;
}
