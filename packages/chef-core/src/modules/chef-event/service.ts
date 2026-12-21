import type { z } from '@medusajs/framework/zod';
import { eventFilters, type calendarQuery } from '../../lib/chef-workspace/query';
import { DEFAULT_DISPLAY_MINUTES, summaryFields, type PrivateEventRead } from '../../lib/chef-workspace/private-event';
import { createHash, randomUUID } from 'node:crypto';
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
import { alreadyChanged, eventRevision, type EventFields, type PendingChange } from './changes';
import { GUEST_ACKNOWLEDGMENT, REJECTION_EMAIL_EVENT, REJECTION_NOTICE, REQUEST_EMAIL_ATTEMPTS, REQUEST_EMAIL_EVENT, type RequestEmail } from './emails';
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

  @InjectManager()
  async claimAcceptance(
    input: {
      id: string;
      token: string;
      updatedAt: Date;
      start: string;
      end: string;
      snapshot: Record<string, unknown>;
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    return this.claimAcceptance_(input, context);
  }

  @InjectTransactionManager()
  protected async claimAcceptance_(
    input: {
      id: string;
      token: string;
      updatedAt: Date;
      start: string;
      end: string;
      snapshot: Record<string, unknown>;
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    const rows = await context.transactionManager!.execute(
      `update chef_event set "estimatedDuration" = ?, "timeZone" = ?, "acceptanceToken" = ?, "acceptanceExecution" = ?, "occupiedStart" = ?, "occupiedEnd" = ?, "availabilitySnapshot" = ?::jsonb, updated_at = now() where id = ? and status = 'pending' and "acceptanceToken" is null and "productId" is null and deleted_at is null and date_trunc('milliseconds', updated_at) = ? and "acceptanceExecution" = ? and exists(select 1 from chef_event_acceptance_attempt a where a.id = ? and a.event_id = chef_event.id and a.state = 'active') returning id`,
      [
        input.snapshot.duration_minutes,
        input.snapshot.timezone,
        input.token,
        input.token,
        input.start,
        input.end,
        JSON.stringify(input.snapshot),
        input.id,
        input.updatedAt,
        input.token,
        input.token,
      ],
    );
    if (!rows.length) {
      const [identical] = await context.transactionManager!.execute(
        `select id from chef_event where id = ? and "acceptanceExecution" = ? and deleted_at is null
          and ("acceptanceToken" = ? or (status in ('confirmed','completed') and "productId" is not null))
          and "occupiedStart" = ? and "occupiedEnd" = ? and "availabilitySnapshot" = ?::jsonb`,
        [input.id, input.token, input.token, input.start, input.end, JSON.stringify(input.snapshot)],
      );
      if (identical) return;
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        'Event changed or acceptance is already in progress. Reload before accepting.',
      );
    }
  }

  @InjectManager()
  async releaseAcceptance(id: string, token: string, @MedusaContext() context: Context<EntityManager> = {}) {
    return this.releaseAcceptance_(id, token, context);
  }

  @InjectTransactionManager()
  protected async releaseAcceptance_(
    id: string,
    token: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    const rows = await context.transactionManager!.execute(
      `update chef_event set "acceptanceToken" = null, "occupiedStart" = null, "occupiedEnd" = null, "availabilitySnapshot" = null, updated_at = now() where id = ? and "acceptanceToken" = ? and status = 'pending' and "productId" is null returning id`,
      [id, token],
    );
    if (rows.length)
      await context.transactionManager!.execute(
        `update chef_event_acceptance_attempt set state = 'aborted', updated_at = now() where id = ? and event_id = ? and state = 'active'`,
        [token, id],
      );
    const [attempt] = await context.transactionManager!.execute(
      `select state from chef_event_acceptance_attempt where id = ? and event_id = ?`,
      [token, id],
    );
    return rows.length > 0 || attempt?.state === 'aborted';
  }

  /** Called only after owned product cleanup and reservation release have completed. */
  @InjectManager()
  async completeAcceptanceCleanup(
    id: string,
    token: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    return this.completeAcceptanceCleanup_(id, token, context);
  }

  @InjectTransactionManager()
  protected async completeAcceptanceCleanup_(
    id: string,
    token: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    await context.transactionManager!.execute(
      `update chef_event_acceptance_attempt set cleanup_completed_at = coalesce(cleanup_completed_at, now()), updated_at = now()
       where id = ? and event_id = ? and state = 'aborted'`,
      [token, id],
    );
  }

  @InjectManager()
  async bindAcceptance(
    input: {
      eventId: string;
      actorId: string;
      requestKey?: string;
      body: Record<string, unknown>;
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    return this.bindAcceptance_(input, context);
  }

  @InjectTransactionManager()
  protected async bindAcceptance_(
    input: {
      eventId: string;
      actorId: string;
      requestKey?: string;
      body: Record<string, unknown>;
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    const manager = context.transactionManager!;
    const [event] = await manager.execute(
      'select * from chef_event where id = ? and deleted_at is null for update',
      [input.eventId],
    );
    if (!event) throw new MedusaError(MedusaError.Types.NOT_FOUND, 'Event not found.');
    let attempt;
    if (input.requestKey) {
      [attempt] = await manager.execute(
        `select * from chef_event_acceptance_attempt where event_id = ? and actor_id = ? and request_key = ?`,
        [input.eventId, input.actorId, input.requestKey],
      );
    } else if (event.acceptanceExecution) {
      [attempt] = await manager.execute('select * from chef_event_acceptance_attempt where id = ?', [
        event.acceptanceExecution,
      ]);
    }
    if (attempt) {
      const [same] = await manager.execute(
        'select actor_id = ? and input = ?::jsonb as matches from chef_event_acceptance_attempt where id = ?',
        [input.actorId, JSON.stringify(input.body), attempt.id],
      );
      if (!same?.matches)
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          'This acceptance attempt belongs to another actor or different input.',
        );
      return attempt;
    }
    if (event.status !== 'pending' || event.productId || event.acceptanceToken)
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        'Only an unclaimed pending request can start an acceptance attempt.',
      );
    if (event.acceptanceExecution) {
      const [prior] = await manager.execute(
        'select state, cleanup_completed_at from chef_event_acceptance_attempt where id = ?',
        [event.acceptanceExecution],
      );
      if (prior?.state !== 'aborted' || !prior.cleanup_completed_at)
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          'Resume or finish cleanup of the existing acceptance attempt.',
        );
    }
    const key = input.requestKey || randomUUID();
    const id =
      'accept_' +
      createHash('sha256')
        .update(JSON.stringify([input.eventId, input.actorId, key]))
        .digest('hex');
    await manager.execute(
      `insert into chef_event_acceptance_attempt(id,event_id,actor_id,request_key,input) values(?,?,?,?,?::jsonb)`,
      [id, input.eventId, input.actorId, key, JSON.stringify(input.body)],
    );
    await manager.execute('update chef_event set "acceptanceExecution" = ? where id = ?', [
      id,
      input.eventId,
    ]);
    return {
      id,
      event_id: input.eventId,
      actor_id: input.actorId,
      request_key: key,
      input: input.body,
      state: 'active',
    };
  }

  @InjectManager()
  async abortUnclaimedAcceptance(
    id: string,
    token: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    return this.abortUnclaimedAcceptance_(id, token, context);
  }

  @InjectTransactionManager()
  protected async abortUnclaimedAcceptance_(
    id: string,
    token: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    const [event] = await context.transactionManager!.execute(
      `select id from chef_event where id = ? and "acceptanceExecution" = ?
      and status = 'pending' and "acceptanceToken" is null and "productId" is null for update`,
      [id, token],
    );
    if (!event) return false;
    const rows = await context.transactionManager!.execute(
      `update chef_event_acceptance_attempt set state = 'aborted', updated_at = now()
      where id = ? and event_id = ? and state in ('active','aborted') returning id`,
      [token, id],
    );
    return rows.length > 0;
  }

  @InjectManager()
  async finalizeAcceptance(
    input: {
      id: string;
      token: string;
      productId: string;
      chefNotes?: string;
      acceptedBy?: string;
      sendAcceptanceEmail?: boolean;
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    return this.finalizeAcceptance_(input, context);
  }

  @InjectTransactionManager()
  protected async finalizeAcceptance_(
    input: {
      id: string;
      token: string;
      productId: string;
      chefNotes?: string;
      acceptedBy?: string;
      sendAcceptanceEmail?: boolean;
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    const manager = context.transactionManager!;
    const rows = await manager.execute(
      `update chef_event set status = 'confirmed', "productId" = ?, "acceptanceToken" = null,
      "acceptedAt" = now(), "acceptedBy" = ?, "chefNotes" = ?, "sendAcceptanceEmail" = ?, updated_at = now()
      where id = ? and status = 'pending' and "acceptanceToken" = ? and "acceptanceExecution" = ? and "productId" is null and deleted_at is null returning *`,
      [
        input.productId,
        input.acceptedBy || 'chef',
        input.chefNotes ?? null,
        input.sendAcceptanceEmail ?? true,
        input.id,
        input.token,
        input.token,
      ],
    );
    const [event] = rows.length
      ? rows
      : await manager.execute(
          `select * from chef_event where id = ? and "acceptanceExecution" = ? and "productId" = ? and status in ('confirmed','completed') and deleted_at is null`,
          [input.id, input.token, input.productId],
        );
    if (!event) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'Acceptance claim was lost.');
    await manager.execute(
      `update chef_event_acceptance_attempt set state = 'finalized', updated_at = now() where id = ? and event_id = ?`,
      [input.token, input.id],
    );
    return event;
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