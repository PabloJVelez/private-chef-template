import { Migration } from '@medusajs/framework/mikro-orm/migrations';

export class Migration20261227000100 extends Migration {
  override async up(): Promise<void> {
    this.addSql('create table if not exists "chef_stripe_registration" ("id" text not null, "attempt" text not null, "kind" text not null, "state_hash" text null, "expires_at" timestamptz not null, "account_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "chef_stripe_registration_pkey" primary key ("id"));');
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "chef_stripe_registration" cascade;');
  }
}
