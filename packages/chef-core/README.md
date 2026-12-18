# @pabs/chef-core (two-chef pilot)

The private-chef domain as a Medusa plugin, for the two-chef local pilot on CF-Medusa
(`cf-medusa/apps/chef-api`). It holds only what a **pending request** needs. `apps/medusa` is unchanged and keeps
running as before; this package is a copy of the parts the pilot uses, not yet the source of truth.

Build: `../../node_modules/.bin/medusa plugin:build` (after `yarn workspaces focus medusa-root @pabs/chef-core`).
It builds against this repository's Medusa 2.22.6; CF-Medusa bundles it with its own Medusa 2.23.1
(one copy of `@medusajs/*`), as it does the product-reviews plugin.

## Contents

| Path | From `apps/medusa/src` |
| --- | --- |
| `modules/menu`, `experience-type`, `availability`, `scheduling`, `chef-event` | Copied (two changes below) |
| `modules/google-calendar-connection` | **Stub**: same module name and the two read methods `lib/availability/query.ts` uses; no tables, tokens or Google calls |
| `lib/availability/{query,slots,policy-error}.ts` | Copied unchanged |
| `lib/availability/google-busy.ts` | **Stub**: same exports, no Google API |
| `lib/chef-workspace/{query,private-event,contracts}.ts`, `lib/chef-event-*.ts`, `lib/acceptance-messages.ts` | Copied (smallest pieces the copied services import) |
| `links/product-menu.ts`, `workflows/create-chef-event.ts` | Copied unchanged |
| `api/store/{menus,experience-types,availability}/**` | Copied (GET only, as in the template) |
| `api/store/chef-events/route.ts` | Copied (POST only). `[id]/route.ts` and `[id]/initialize-cart` are not included |
| `api/admin/chef-events/route.ts`, `[id]/route.ts`, `api/admin/menus/route.ts` | **New**, GET only |
| `admin/routes/{menus,chef-events,chef-events/[id]}` | **New**, read-only pages; no `react-router-dom` import (a plugin's own copy does not share the dashboard's router) |

## Changes from the template, and why

Each is a SQLite incompatibility shown by a failing run first (evidence in the pilot report), kept inside the owning
module, and behaving the same on Postgres. Recheck when CF-Medusa's SQL translation (`pg-sql.ts`) changes.

1. `modules/availability/service.ts` `saveSchedule`: `updated_at = now()` became a bound ISO timestamp.
   CF-Medusa's SQLite runtime has no `now()` ("no such function: now").
2. `modules/scheduling/service.ts` `overlapping_`: `set local statement_timeout = '5s'` runs only when the manager is
   Postgres ("near \"set\": syntax error" on SQLite, where a single-threaded Durable Object has no equivalent).

Not changed because the pilot never calls them, so they still need porting: `chef-event/service.ts`
`readCalendarEvents_` (also `set local statement_timeout`, plus `interval` arithmetic) and every acceptance,
schedule-edit and reservation write (raw SQL with `for update`, Postgres exclusion constraints).

## Submission keys (one request per storefront submission)

The request form gets a key per page load (`apps/storefront/app/routes/request._index.tsx` loader, kept in state
across revalidation, posted as the hidden `submissionKey`). `POST /store/chef-events` takes it as
`submission_key`; every copy of one submission (a double click, a resent form, a retry after a lost response)
carries the same key, so:

- the first copy creates the request (201); every other copy gets that request back (200), creates nothing and
  emits no events (`create-chef-event-workflow` runs its two `emitEventStep`s only for a new request);
- a different submission under a used key is a 409, and the storefront asks to reload the page;
- both answers are a receipt (`chefEvent` with what was booked, without the customer's contact details).

The owning module does it (`modules/chef-event/service.ts` `createChefEventSubmission`, `submission.ts`): a nullable
`chef_event.submission_key` column with a unique index (`submission_key IS NOT NULL AND deleted_at IS NULL`), so
concurrent copies are settled by the database, and the copy whose insert loses returns the winner's request. A
store is per chef, so keys are per chef. Requests without a key behave as before.

**Migration.** `Migration20261218152748` is the statements `medusa plugin:db:generate` writes for this model
change, checked on Postgres (`up`, `down`, `up`) and on CF-Medusa's SQLite (`cf-medusa/apps/chef-api`, per-store
migrations). `plugin:db:generate` itself stops on this package (chef-event's models export `ChefEvent` twice, by
name and as default), so it was run for chef-event alone with the same Medusa code. Run against a database at the
previous migration, the generator also proposes dropping `chef_event_schedule_edit`, the `chef_event_no_overlap`
exclusion index and other constraints the hand-written migrations create outside the models: never keep those
statements from a generated migration here.

**Known gap.** If the store dies after the request is written and before its events are staged, the events are
lost, and a retry (a copy) does not send them either. Notification recovery is separate work.
