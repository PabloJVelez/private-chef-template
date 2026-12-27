import type { Context } from '@medusajs/framework/types';
// Medusa 2.7 predates the framework MikroORM re-export.
// eslint-disable-next-line @medusajs/no-mikroorm-direct-import
import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
} from '@medusajs/framework/utils';
import { availabilitySettingsSchema, type Settings } from '../../lib/availability/slots';
import { AvailabilitySetting } from './models/availability-setting';

export default class AvailabilityModuleService extends MedusaService({
  AvailabilitySetting,
}) {
  @InjectManager()
  async saveSchedule(input: Settings, @MedusaContext() context: Context<EntityManager> = {}) {
    return this.saveSchedule_(availabilitySettingsSchema.parse(input), context);
  }

  @InjectTransactionManager()
  protected async saveSchedule_(settings: Settings, @MedusaContext() context: Context<EntityManager> = {}) {
    // A schedule is a complete snapshot. Medusa 2.7's generated update deep-merges
    // JSON, retaining deleted weekdays/exception dates. Replace both maps in one
    // transaction, including on first save, and return exactly the persisted row.
    //
    // `google_mode` is not part of a schedule save: a first schedule starts without calendar checks, and after that only
    // setGoogleMode changes it, so a page opened before the chef changed it cannot switch checks back.
    //
    // chef-core (two-chef pilot) change from apps/medusa: `updated_at` is a bound timestamp instead of `now()`,
    // which CF-Medusa's SQLite runtime does not provide (evidence: "no such function: now"). Postgres accepts the
    // bound ISO-8601 value for timestamptz, so the statement behaves the same on both.
    const at = new Date().toISOString();
    await context.transactionManager!.execute(
      `insert into availability_setting (id, timezone, weekly, overrides, google_mode, notice_rules)
       values ('chef-default', ?, ?::jsonb, ?::jsonb, ?, ?::jsonb)
       on conflict (id) do update set timezone = excluded.timezone,
         weekly = excluded.weekly, overrides = excluded.overrides, notice_rules = coalesce(excluded.notice_rules, availability_setting.notice_rules),
         updated_at = case when availability_setting.updated_at > ? then availability_setting.updated_at else ? end, deleted_at = null`,
      [
        settings.timezone,
        JSON.stringify(settings.weekly),
        JSON.stringify(settings.overrides),
        'internal_only',
        settings.notice_rules == null ? null : JSON.stringify(settings.notice_rules),
        at,
        at,
      ],
    );
    // Read through the module: on SQLite `returning *` gives the JSON columns as text, not as the saved values.
    const [saved] = await this.listAvailabilitySettings({ id: 'chef-default' }, {}, context);
    return saved as unknown as Settings & { id: string };
  }

  /** The calendar-check setting and the revision its next change has to name; null before the first schedule. */
  @InjectManager()
  async readGoogleMode(@MedusaContext() context: Context<EntityManager> = {}): Promise<{ mode: Settings['google_mode']; revision: string } | null> {
    const [row] = await this.listAvailabilitySettings({ id: 'chef-default' }, { take: 1 }, context);
    return row ? { mode: row.google_mode, revision: new Date(row.updated_at).toISOString() } : null;
  }

  /** Changes only the setting, and only from the revision the chef saw. */
  @InjectManager()
  async setGoogleMode(input: { mode: Settings['google_mode']; expectedRevision: string }, @MedusaContext() context: Context<EntityManager> = {}): Promise<boolean> {
    return this.setGoogleMode_(input, context);
  }

  @InjectTransactionManager()
  protected async setGoogleMode_(input: { mode: Settings['google_mode']; expectedRevision: string }, @MedusaContext() context: Context<EntityManager> = {}): Promise<boolean> {
    const current = await this.readGoogleMode(context);
    if (!current || current.revision !== input.expectedRevision) return false;
    // Always later than the revision it replaces, even within one millisecond.
    const at = new Date(Math.max(Date.now(), Date.parse(current.revision) + 1)).toISOString();
    await context.transactionManager!.execute(`update availability_setting set google_mode = ?, updated_at = ? where id = 'chef-default'`, [input.mode, at]);
    return true;
  }
}
