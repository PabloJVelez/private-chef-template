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
