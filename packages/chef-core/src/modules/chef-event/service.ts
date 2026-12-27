import type { z } from '@medusajs/framework/zod';
import { eventFilters, type calendarQuery } from '../../lib/chef-workspace/query';
import { DEFAULT_DISPLAY_MINUTES, summaryFields, type PrivateEventRead } from '../../lib/chef-workspace/private-event';
import { AcceptanceAttempt } from './models/acceptance-attempt';
import type { Context } from '@medusajs/framework/types';
import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from '@medusajs/framework/utils';
import ChefEventModel from './models/chef-event';
import { alreadyChanged, cancellationRefusal, EVENT_CHANGED, eventRevision, FINISH_ACCEPTANCE_FIRST, isChangeable, type EventFields, type PendingChange } from './changes';
import { ACCEPTANCE_EMAIL_EVENT, ACCEPTANCE_NOTICE, GUEST_ACKNOWLEDGMENT, REJECTION_EMAIL_EVENT, REJECTION_NOTICE, REQUEST_EMAIL_ATTEMPTS, REQUEST_EMAIL_EVENT, type RequestEmail } from './emails';
import { submissionMatches, type SubmissionCandidate, REQUEST_UPDATED_SINCE } from './submission';

/**
 * What a new request has to reach: the chef's notification and, for a store with a connected calendar, its
 * calendar. One event per destination, enqueued in the transaction that writes the request (createChefEventRequest).
 */
export const CHEF_EVENT_REQUEST_EVENTS = ['chef-event.requested', 'google-calendar.sync-requested'] as const;
/** Bounded delivery attempts for those events (the event bus default is a single attempt), with exponential backoff. */
export const CHEF_EVENT_REQUEST_ATTEMPTS = 5;

/** Rows per read of the calendar. */
const CALENDAR_PAGE = 1000;

/** A stored request answering a copy of its submission, or a conflict when the key was used for another one. */
export function replayOrConflict(existing: any, candidate: SubmissionCandidate) {
  if (!submissionMatches(existing, candidate)) {
    // Once the chef has edited the request, a late copy of the original submission no longer matches it. A guest told to
    // submit again would make a second request.
    if (candidate.expectedPricePerPerson === undefined && new Date(existing.updated_at).getTime() !== new Date(existing.created_at).getTime()) {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        'The chef already has this request and has updated it since. Do not submit it again. Contact the chef to check or change the details.',
        REQUEST_UPDATED_SINCE,
      );
    }
    throw new MedusaError(
      MedusaError.Types.CONFLICT,
      candidate.expectedPricePerPerson === undefined
        ? 'This submission key was already used for a different request. Reload the form and submit again.'
        : 'A request was already saved with different details. No changes were made. Check the original in Events.',
    );
  }
  return existing;
}
import type { ChefEventAdditionalCharge } from './models/chef-event';

/** A repeat of the same acceptance (same chef, request key and body) gets its attempt back; anything else is refused. */
function sameAttempt(attempt: any, input: { eventId: string; actorId: string; body: Record<string, unknown> }) {
  const stored = typeof attempt.input === 'string' ? JSON.parse(attempt.input) : attempt.input;
  if (attempt.event_id !== input.eventId || attempt.actor_id !== input.actorId || JSON.stringify(stored) !== JSON.stringify(input.body))
    throw new MedusaError(MedusaError.Types.CONFLICT, 'This request key was already used for a different acceptance. Reload the event and accept again.');
  return attempt;
}

type MutableAdditionalChargeInput = {
  id?: string;
  name: string;
  amount: number;
  status?: 'pending' | 'paid' | 'void';
  notes?: string | null;
  sort_order?: number | null;
};

type MarkChargePaidInput = {
  chargeId: string;
  orderId: string;
  paidAt?: Date;
};

class ChefEventModuleService extends MedusaService({
  AcceptanceAttempt,
  ChefEvent: ChefEventModel,
}) {
  /**
   * Writes a new request and enqueues its delivery work in one transaction: the request row and one durable event
   * per destination (CHEF_EVENT_REQUEST_EVENTS, with bounded attempts) commit together or not at all. The events
   * are not part of a workflow event group, so crash recovery of the calling workflow cannot clear them; they are
   * delivered from the store's alarm. Nothing external is called inside the transaction: the event bus only records
   * the work. Fails (writing nothing) when the module has no event bus. `notify: false` leaves out those two events.
   * `emails` adds one event per email (emails.ts), whatever `notify` says.
   */
  @InjectTransactionManager()
  async createChefEventRequest(data: Record<string, any>, notify = true, emails: RequestEmail[] = [], @MedusaContext() sharedContext: Context<EntityManager> = {}) {
    const eventBus = (this as unknown as { eventBusModuleService_?: { emit(messages: unknown, options?: Record<string, unknown>): Promise<void> } })
      .eventBusModuleService_;
    if ((notify || emails.length) && !eventBus) throw new Error('chef-event requests need the event bus to record their notifications');
    const acknowledged = emails.filter((e) => e.kind === 'guest').map((e) => e.to);
    const row = acknowledged.length
      ? { ...data, emailHistory: [{ type: GUEST_ACKNOWLEDGMENT, recipients: acknowledged, queuedAt: new Date().toISOString() }] }
      : data;
    const created = await this.createChefEvents(row as any, sharedContext);
    const chefEvent = Array.isArray(created) ? created[0] : created;
    for (const name of notify ? CHEF_EVENT_REQUEST_EVENTS : []) {
      const eventData = name === 'google-calendar.sync-requested' ? { chefEventId: chefEvent.id, operation: 'upsert' } : { chefEventId: chefEvent.id };
      await eventBus!.emit({ name, data: eventData }, { attempts: CHEF_EVENT_REQUEST_ATTEMPTS });
    }
    for (const email of emails) {
      await eventBus!.emit({ name: REQUEST_EMAIL_EVENT, data: { chefEventId: chefEvent.id, ...email } }, { attempts: REQUEST_EMAIL_ATTEMPTS });
    }
    return chefEvent;
  }

  /** The request created by a storefront submission, if any (see submission.ts). */
  async retrieveSubmission(submissionKey: string) {
    const [existing] = await this.listChefEvents({ submission_key: submissionKey }, { take: 1 });
    return existing ?? null;
  }

  /**
   * Creates the request for one storefront submission (`data.submission_key`), or, when a copy of the submission
   * created it first, returns that one. The unique index on submission_key settles concurrent copies: the one
   * whose insert loses finds the winner's request. A different submission under the same key is a conflict.
   */
  async createChefEventSubmission(
    data: Record<string, any> & { submission_key: string },
    candidate: SubmissionCandidate,
    notify = true,
    emails: RequestEmail[] = [],
  ): Promise<{ chefEvent: any; replayed: boolean }> {
    try {
      return { chefEvent: await this.createChefEventRequest(data, notify, emails), replayed: false };
    } catch (err) {
      const existing = await this.retrieveSubmission(data.submission_key);
      if (!existing) throw err;
      return { chefEvent: replayOrConflict(existing, candidate), replayed: true };
    }
  }

  /** A request with the revision a change to it has to name (changes.ts). */
  @InjectManager()
  async readRevisedEvent(id: string, @MedusaContext() context: Context<EntityManager> = {}): Promise<{ event: any; revision: string }> {
    // The revision is read first: a change landing in between makes it too old, which refuses a later write
    const [row] = await (context.transactionManager ?? context.manager!).execute('select * from chef_event where id = ? and deleted_at is null', [id]);
    if (!row) throw new MedusaError(MedusaError.Types.NOT_FOUND, `Chef event with id ${id} not found`);
    return { event: await this.retrieveChefEvent(id, {}, context), revision: eventRevision(row) };
  }

  /**
   * Writes one change to a pending request, unless it was already made (`replayed`) or the request is no longer the one
   * the chef saw. The check, the write and the guest's queued rejection email commit together or not at all.
   */
  @InjectTransactionManager()
  async changePendingEvent(
    change: PendingChange & { set: EventFields; emailGuestRejection?: boolean },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ event: any; revision: string; replayed: boolean }> {
    const before = await this.readRevisedEvent(change.id, context);
    if (alreadyChanged(before.event, before.revision, change)) return { ...before, replayed: true };
    const set: EventFields = { ...change.set };
    if (change.emailGuestRejection) {
      const eventBus = (this as unknown as { eventBusModuleService_?: { emit(messages: unknown, options?: Record<string, unknown>): Promise<void> } })
        .eventBusModuleService_;
      if (!eventBus) throw new Error('chef-event needs the event bus to record the rejection email');
      const to = before.event.email as string;
      set.emailHistory = [...(Array.isArray(before.event.emailHistory) ? before.event.emailHistory : []), { type: REJECTION_NOTICE, recipients: [to], queuedAt: new Date().toISOString() }];
      await eventBus.emit({ name: REJECTION_EMAIL_EVENT, data: { chefEventId: change.id, to } }, { attempts: REQUEST_EMAIL_ATTEMPTS });
    }
    await this.updateChefEvents({ ...set, id: change.id } as any, context);
    return { ...(await this.readRevisedEvent(change.id, context)), replayed: false };
  }

  /**
   * Requests whose display interval touches [query.start, query.end), oldest first: at most `limit` of them. An
   * interval is half open and an unknown duration shows as 60 minutes; a zero duration is a point.
   *
   * Medusa's own list API reads a superset (a row's end depends on its duration, so the lower bound is the range's
   * start minus the longest duration), and the exact overlap is decided here. The template's version was raw
   * PostgreSQL (`interval` arithmetic, `set local statement_timeout`) comparing the query's text dates, which on
   * SQLite would compare them as text: an offset such as `-08:00` has to become an instant first.
   */
  @InjectManager()
  async readCalendarEvents(
    query: z.infer<typeof calendarQuery>,
    limit: number,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<PrivateEventRead[]> {
    const start = Date.parse(query.start);
    const end = Date.parse(query.end);
    const filters = eventFilters(query);
    const before = { $lt: new Date(end) };
    const [longest] = await this.listChefEvents(
      { ...filters, requestedDate: before, estimatedDuration: { $gt: DEFAULT_DISPLAY_MINUTES } },
      { select: ['id', 'estimatedDuration'], order: { estimatedDuration: 'DESC' }, take: 1 },
      context,
    );
    const earliest = new Date(start - Number(longest?.estimatedDuration ?? DEFAULT_DISPLAY_MINUTES) * 60000);
    const events: PrivateEventRead[] = [];
    for (let skip = 0; events.length < limit; skip += CALENDAR_PAGE) {
      const page = (await this.listChefEvents(
        { ...filters, requestedDate: { ...before, $gte: earliest } },
        { select: [...summaryFields], order: { requestedDate: 'ASC', id: 'ASC' }, skip, take: CALENDAR_PAGE },
        context,
      )) as PrivateEventRead[];
      events.push(...page.filter((event) => {
        const from = new Date(event.requestedDate!).getTime();
        const minutes = Number(event.estimatedDuration ?? DEFAULT_DISPLAY_MINUTES);
        return minutes === 0 ? from >= start : from + minutes * 60000 > start;
      }));
      if (page.length < CALENDAR_PAGE) break;
    }
    return events.slice(0, limit);
  }

  /**
   * chef-core (two-chef pilot): acceptance in three steps, each one transaction. The template's versions were raw
   * PostgreSQL (`now()`, `::jsonb`, `date_trunc`, `for update`) and could not run on a store's SQLite database.
   *
   * 1. `beginAcceptance` binds the attempt to the request the chef saw (its revision) and marks the request as being
   *    accepted, which blocks every other change to it (changes.ts `isChangeable`).
   * 2. The scheduling module claims the time, or refuses it if it overlaps (lib/event-acceptance.ts).
   * 3. `finishAcceptance` confirms the request, or `abortAcceptance` returns it to pending when the time was refused.
   * A run stopped between steps leaves the attempt `active`; running it again continues from where it stopped.
   */
  @InjectTransactionManager()
  async beginAcceptance(
    input: {
      attemptId: string;
      eventId: string;
      expectedRevision: string;
      actorId: string;
      requestKey: string;
      body: Record<string, unknown>;
      start: string;
      end: string;
      snapshot: Record<string, unknown>;
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ attempt: any; started: boolean }> {
    const [existing] = await this.listAcceptanceAttempts({ id: input.attemptId }, { take: 1 }, context);
    if (existing) return { attempt: sameAttempt(existing, input), started: false };
    const { event, revision } = await this.readRevisedEvent(input.eventId, context);
    if (revision !== input.expectedRevision) throw new MedusaError(MedusaError.Types.CONFLICT, EVENT_CHANGED);
    if (!isChangeable(event)) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'Only a pending request can be accepted.');
    const attempt = await this.createAcceptanceAttempts(
      { id: input.attemptId, event_id: input.eventId, actor_id: input.actorId, request_key: input.requestKey, input: input.body, state: 'active' } as any,
      context,
    );
    await this.updateChefEvents(
      {
        id: input.eventId,
        acceptanceExecution: input.attemptId,
        acceptanceToken: input.attemptId,
        occupiedStart: new Date(input.start),
        occupiedEnd: new Date(input.end),
        availabilitySnapshot: input.snapshot,
      } as any,
      context,
    );
    return { attempt, started: true };
  }

  /**
   * Confirms the request of an active attempt whose time is reserved, and queues the guest's notice with it. Run again
   * for a confirmed request, it changes nothing.
   */
  @InjectTransactionManager()
  async finishAcceptance(
    input: { attemptId: string; eventId: string; acceptedBy: string; chefNotes: string | null; emailGuest: boolean; productId?: string },
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    const [attempt] = await this.listAcceptanceAttempts({ id: input.attemptId, event_id: input.eventId }, { take: 1 }, context);
    const event = await this.retrieveChefEvent(input.eventId, {}, context);
    if (attempt?.state === 'finalized' && event.status === 'confirmed' && event.acceptanceExecution === input.attemptId) return event;
    if (attempt?.state !== 'active' || event.status !== 'pending' || event.acceptanceToken !== input.attemptId)
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'This acceptance is no longer in progress. Reload the event.');
    const set: Record<string, unknown> = {
      id: input.eventId,
      status: 'confirmed',
      acceptanceToken: null,
      acceptedAt: new Date(),
      acceptedBy: input.acceptedBy,
      // The calendar uses the appointment duration, not the buffered reservation.
      // Change it only on success: losing an attempt must preserve the original request.
      estimatedDuration: event.availabilitySnapshot?.duration_minutes ?? event.estimatedDuration,
      chefNotes: input.chefNotes,
      sendAcceptanceEmail: input.emailGuest,
      // The booking's draft ticket, when the store makes them (lib/event-ticket.ts)
      ...(input.productId ? { productId: input.productId } : {}),
    };
    if (input.emailGuest) {
      const eventBus = (this as unknown as { eventBusModuleService_?: { emit(messages: unknown, options?: Record<string, unknown>): Promise<void> } })
        .eventBusModuleService_;
      if (!eventBus) throw new Error('chef-event needs the event bus to record the acceptance email');
      const to = event.email as string;
      set.emailHistory = [...(Array.isArray(event.emailHistory) ? event.emailHistory : []), { type: ACCEPTANCE_NOTICE, recipients: [to], queuedAt: new Date().toISOString() }];
      await eventBus.emit({ name: ACCEPTANCE_EMAIL_EVENT, data: { chefEventId: input.eventId, attemptId: input.attemptId, to } }, { attempts: REQUEST_EMAIL_ATTEMPTS });
    }
    await this.updateChefEvents(set as any, context);
    await this.updateAcceptanceAttempts({ id: input.attemptId, state: 'finalized' } as any, context);
    return this.retrieveChefEvent(input.eventId, {}, context);
  }

  /**
   * Returns the request of an active attempt to pending, with no claim on any time, and ends the attempt. Only for an
   * attempt that holds no reservation: the caller has seen its claim refused. Returns false when there was nothing to undo.
   */
  @InjectTransactionManager()
  async abortAcceptance(input: { attemptId: string; eventId: string }, @MedusaContext() context: Context<EntityManager> = {}) {
    const [attempt] = await this.listAcceptanceAttempts({ id: input.attemptId, event_id: input.eventId }, { take: 1 }, context);
    const event = await this.retrieveChefEvent(input.eventId, {}, context);
    if (attempt?.state !== 'active' || event.status !== 'pending' || event.acceptanceToken !== input.attemptId) return false;
    await this.updateChefEvents(
      { id: input.eventId, acceptanceToken: null, acceptanceExecution: null, occupiedStart: null, occupiedEnd: null, availabilitySnapshot: null } as any,
      context,
    );
    await this.updateAcceptanceAttempts({ id: input.attemptId, state: 'aborted', cleanup_completed_at: new Date() } as any, context);
    return true;
  }

  /**
   * Phase 4.5: marks a settled booking cancelled, keeping its time, duration, price and acceptance. Only the first step:
   * its reservation is released next, by its exact owner and attempt (lib/event-cancellation.ts). Refuses anything but a
   * confirmed booking whose acceptance finished, with nothing paid or linked. A booking already cancelled is answered as
   * `replayed`, whatever revision is named: the caller still releases and verifies its time.
   */
  @InjectTransactionManager()
  async cancelBooking(
    input: { id: string; expectedRevision: string; ownTicket?: string },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ event: any; revision: string; replayed: boolean }> {
    const before = await this.readRevisedEvent(input.id, context);
    const { event } = before;
    if (event.status === 'cancelled' && event.acceptanceExecution && event.acceptedAt) return { ...before, replayed: true };
    if (before.revision !== input.expectedRevision) throw new MedusaError(MedusaError.Types.CONFLICT, EVENT_CHANGED);
    const why = cancellationRefusal(event, input.ownTicket);
    if (why) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, why);
    const [attempt] = await this.listAcceptanceAttempts({ id: event.acceptanceExecution, event_id: input.id }, { take: 1 }, context);
    if (attempt?.state !== 'finalized') throw new MedusaError(MedusaError.Types.NOT_ALLOWED, FINISH_ACCEPTANCE_FIRST);
    await this.updateChefEvents({ id: input.id, status: 'cancelled' } as any, context);
    return { ...(await this.readRevisedEvent(input.id, context)), replayed: false };
  }

  private normalizeExistingCharges(raw: unknown): ChefEventAdditionalCharge[] {
    if (!Array.isArray(raw)) {
      return []
    }

    return raw.filter((row): row is ChefEventAdditionalCharge => {
      return (
        typeof row === "object" &&
        row !== null &&
        typeof (row as ChefEventAdditionalCharge).id === "string" &&
        typeof (row as ChefEventAdditionalCharge).name === "string" &&
        typeof (row as ChefEventAdditionalCharge).amount === "number" &&
        typeof (row as ChefEventAdditionalCharge).status === "string"
      )
    })
  }

  private nowIso(): string {
    return new Date().toISOString()
  }

  private normalizeIncomingRows(
    incoming: MutableAdditionalChargeInput[],
    existingById: Map<string, ChefEventAdditionalCharge>,
  ): ChefEventAdditionalCharge[] {
    const now = this.nowIso()

    return incoming.map((row, index) => {
      const id = row.id?.trim() || `charge_${crypto.randomUUID()}`
      const prior = existingById.get(id)

      if (row.amount < 0 || !Number.isInteger(row.amount)) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `additionalCharges[${index}].amount must be a non-negative integer (cents)`,
        )
      }

      if (prior?.status === "paid") {
        if (row.name !== prior.name || row.amount !== prior.amount) {
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            `Paid additional charge rows cannot change name or amount (id: ${id})`,
          )
        }
      }

      const status = row.status ?? prior?.status ?? "pending"
      const created_at = prior?.created_at ?? now
      const paid_at = status === "paid" ? prior?.paid_at ?? now : null
      const paid_order_id = status === "paid" ? prior?.paid_order_id ?? null : null

      return {
        id,
        name: row.name.trim(),
        amount: row.amount,
        status,
        notes: row.notes ?? null,
        sort_order: row.sort_order ?? null,
        created_at,
        updated_at: now,
        paid_at,
        paid_order_id,
      }
    })
  }

  async setAdditionalCharges(
    chefEventId: string,
    incoming: MutableAdditionalChargeInput[],
  ) {
    const event = await this.retrieveChefEvent(chefEventId)
    if (!event) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Chef event with id ${chefEventId} not found`,
      )
    }

    const existing = this.normalizeExistingCharges((event as Record<string, unknown>).additionalCharges)
    const existingById = new Map(existing.map((c) => [c.id, c]))
    const normalized = this.normalizeIncomingRows(incoming, existingById)

    const updated = await this.updateChefEvents({
      id: chefEventId,
      additionalCharges: normalized as unknown as never,
    })

    return Array.isArray(updated) ? updated[0] : updated
  }

  async markChargesPaidByOrder(
    chefEventId: string,
    rows: MarkChargePaidInput[],
  ) {
    if (!rows.length) {
      return this.retrieveChefEvent(chefEventId)
    }

    const event = await this.retrieveChefEvent(chefEventId)
    if (!event) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Chef event with id ${chefEventId} not found`,
      )
    }

    const toMark = new Map(rows.map((r) => [r.chargeId, r]))
    const existing = this.normalizeExistingCharges((event as Record<string, unknown>).additionalCharges)
    const now = this.nowIso()

    const next = existing.map((charge) => {
      const marker = toMark.get(charge.id)
      if (!marker || charge.status === "paid") {
        return charge
      }

      return {
        ...charge,
        status: "paid" as const,
        paid_order_id: marker.orderId,
        paid_at: (marker.paidAt ?? new Date(now)).toISOString(),
        updated_at: now,
      }
    })

    const updated = await this.updateChefEvents({
      id: chefEventId,
      additionalCharges: next as unknown as never,
    })

    return Array.isArray(updated) ? updated[0] : updated
  }
}

export default ChefEventModuleService