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
    // chef-core (two-chef pilot) change from apps/medusa: `updated_at` is a bound timestamp instead of `now()`,
    // which CF-Medusa's SQLite runtime does not provide (evidence: "no such function: now"). Postgres accepts the
    // bound ISO-8601 value for timestamptz, so the statement behaves the same on both.
    await context.transactionManager!.execute(
      `insert into availability_setting (id, timezone, weekly, overrides, google_mode, notice_rules)
       values ('chef-default', ?, ?::jsonb, ?::jsonb, ?, ?::jsonb)
       on conflict (id) do update set timezone = excluded.timezone,
         weekly = excluded.weekly, overrides = excluded.overrides,
         google_mode = excluded.google_mode, notice_rules = coalesce(excluded.notice_rules, availability_setting.notice_rules), updated_at = ?, deleted_at = null`,
      [
        settings.timezone,
        JSON.stringify(settings.weekly),
        JSON.stringify(settings.overrides),
        settings.google_mode,
        settings.notice_rules == null ? null : JSON.stringify(settings.notice_rules),
        new Date().toISOString(),
      ],
    );
    // Read through the module: on SQLite `returning *` gives the JSON columns as text, not as the saved values.
    const [saved] = await this.listAvailabilitySettings({ id: 'chef-default' }, {}, context);
    return saved as unknown as Settings & { id: string };
  }
}
