import { Migration } from '@medusajs/framework/mikro-orm/migrations';

/** Phase 5.1B: the Google connection and its sign-in attempts. Reverting drops any stored credentials. */
export class Migration20261221000100 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "chef_google_connection" ("id" text not null, "generation" text not null, "status" text not null, "calendar_id" text not null default 'primary', "scope" text null, "admin_user_id" text null, "access_token_enc" text null, "access_token_expires_at" timestamptz null, "refresh_token_enc" text null, "last_error_code" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "chef_google_connection_pkey" primary key ("id"));`);
    this.addSql(`create table if not exists "chef_google_oauth_state" ("id" text not null, "state_hash" text not null, "admin_user_id" text not null, "origin" text not null, "expected_generation" text not null, "code_verifier_enc" text not null, "expires_at" timestamptz not null, "consumed_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "chef_google_oauth_state_pkey" primary key ("id"));`);
    this.addSql(`create unique index if not exists "IDX_chef_google_oauth_state_state_hash_unique" on "chef_google_oauth_state" ("state_hash") where deleted_at is null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "chef_google_oauth_state" cascade;`);
    this.addSql(`drop table if exists "chef_google_connection" cascade;`);
  }
}
