import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * chef_event.submission_key: one request per storefront submission (see the model).
 *
 * The statements `medusa plugin:db:generate` writes for this model change, and only those: run against a database
 * migrated to the previous migration, the generator also proposes dropping chef_event_schedule_edit, the
 * chef_event_no_overlap exclusion index and other constraints that the hand-written migrations create outside the
 * models. Those are kept.
 */
export class Migration20261218152748 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "chef_event" drop constraint if exists "chef_event_submission_key_unique";`);
    this.addSql(`alter table if exists "chef_event" add column if not exists "submission_key" text null;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_chef_event_submission_key_unique" ON "chef_event" ("submission_key") WHERE submission_key IS NOT NULL AND deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_chef_event_submission_key_unique";`);
    this.addSql(`alter table if exists "chef_event" drop column if exists "submission_key";`);
  }

}
