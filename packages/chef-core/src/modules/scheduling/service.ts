import type { Context } from '@medusajs/framework/types';
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from '@medusajs/framework/utils';
import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import { Reservation } from './models/reservation';

/** The requested time overlaps time another reservation already protects. Nothing was written. */
export class ReservationOverlapError extends MedusaError {
  constructor() {
    super(MedusaError.Types.CONFLICT, 'That time overlaps time that is already reserved.');
  }
}

type Owner = { id: string; ownerId: string; attemptId: string };

/**
 * chef-core (two-chef pilot) change from apps/medusa: `set local statement_timeout` is Postgres-only. CF-Medusa
 * runs modules on SQLite in a single-threaded Durable Object, where the statement fails ("near \"set\": syntax
 * error") and a server-side timeout has no equivalent. The timeout is kept wherever the manager is Postgres.
 */
const isPostgres = (manager: unknown): boolean => {
  const platform = (manager as { getPlatform?: () => unknown })?.getPlatform?.();
  return /postgre/i.test((platform as { constructor?: { name?: string } } | undefined)?.constructor?.name ?? '');
};
type Acquire = Owner & { start: string; end: string };

function interval(start: string, end: string) {
  const from = new Date(start),
    to = new Date(end);
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from >= to)
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Reservation requires a finite ordered interval.');
  return [from.toISOString(), to.toISOString()];
}

/** Internal write owner. Private Events authorizes commands; no public mutation route. */
class SchedulingModuleService extends MedusaService({ Reservation }) {
  /** Consistency check, not a reservation or cross-module concurrency lock. */
  async hasActiveReservationForOwner(ownerId: string): Promise<boolean> {
    const reservations = await this.listReservations(
      { owner_id: ownerId, state: ['held', 'confirmed'] },
      { select: ['id'], take: 1 },
    );
    return reservations.length > 0;
  }

  @InjectManager()
  async acquire(input: Acquire, @MedusaContext() context: Context<EntityManager> = {}) {
    return this.acquire_(input, context);
  }

  @InjectTransactionManager()
  protected async acquire_(input: Acquire, @MedusaContext() context: Context<EntityManager> = {}) {
    const [start, end] = interval(input.start, input.end);
    const manager = context.transactionManager!;
    const now = new Date().toISOString();
    // chef-core (two-chef pilot): the template relied on a PostgreSQL exclusion constraint to refuse overlaps, which
    // SQLite does not have. The overlap check is part of the insert itself: one statement, so no other claim can land
    // between the check and the write. Half-open intervals: a reservation may start exactly where another ends.
    await manager.execute(
      `insert into scheduling_reservation (id, owner_id, attempt_id, starts_at, ends_at, state, created_at, updated_at)
       select ?, ?, ?, ?, ?, 'held', ?, ? where not exists (
         select 1 from scheduling_reservation r where r.id <> ? and r.deleted_at is null
           and r.state in ('held','confirmed') and r.starts_at < ? and r.ends_at > ?)
       on conflict (id) do nothing`,
      [input.id, input.ownerId, input.attemptId, start, end, now, now, input.id, end, start],
    );
    const [row] = await manager.execute('select * from scheduling_reservation where id = ?', [input.id]);
    if (!row) throw new ReservationOverlapError();
    if (
      row.owner_id !== input.ownerId ||
      row.attempt_id !== input.attemptId ||
      new Date(row.starts_at).toISOString() !== start ||
      new Date(row.ends_at).toISOString() !== end ||
      row.state === 'released' ||
      row.deleted_at
    )
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        'Reservation identity was already used with different ownership, timing or a resolved attempt.',
      );
    return row;
  }

  @InjectManager()
  async confirm(input: Owner, @MedusaContext() context: Context<EntityManager> = {}) {
    return this.transition_(input, 'confirmed', context);
  }

  /** Only call after the owning event has atomically made finalization impossible. */
  @InjectManager()
  async release(input: Owner, @MedusaContext() context: Context<EntityManager> = {}) {
    return this.transition_(input, 'released', context);
  }

  @InjectTransactionManager()
  protected async transition_(
    input: Owner,
    state: 'confirmed' | 'released',
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    // chef-core (two-chef pilot): the time is a parameter, as SQLite has no now()
    const rows = await context.transactionManager!.execute(
      `update scheduling_reservation set state = ?, updated_at = case when state = ? then updated_at else ? end
       where id = ? and owner_id = ? and attempt_id = ? and deleted_at is null
       and (state = ? or state = 'held' or (? = 'released' and state = 'confirmed')) returning id`,
      [state, state, new Date().toISOString(), input.id, input.ownerId, input.attemptId, state, state],
    );
    if (!rows.length)
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'Reservation ownership or state does not match.');
  }

  @InjectManager()
  async overlapping(start: string, end: string, @MedusaContext() context: Context<EntityManager> = {}) {
    const [from, to] = interval(start, end);
    if (new Date(to).getTime() - new Date(from).getTime() > 40 * 86400000)
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Availability windows must not exceed 40 days.');
    return this.overlapping_(from, to, context);
  }

  @InjectTransactionManager()
  protected async overlapping_(
    start: string,
    end: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ) {
    const manager = context.transactionManager!;
    if (isPostgres(manager)) await manager.execute(`set local statement_timeout = '5s'`);
    const rows = await manager.execute(
      `select id, owner_id, attempt_id, starts_at, ends_at, state from scheduling_reservation
       where deleted_at is null and state in ('held','confirmed') and starts_at < ? and ends_at > ?
       order by starts_at, id limit 10001`,
      [end, start],
    );
    if (rows.length > 10000) throw new Error('Availability result exceeds the complete-read bound.');
    return rows;
  }
}
export default SchedulingModuleService;
