# @pabs/chef-core

The private-chef domain as a Medusa plugin, for CF-Medusa (`cf-medusa/apps/chef-api`): the single home of the chef
functionality that is ported. It holds **pending requests** (from the storefront, and created in Admin), the **menu,
experience and availability editors**, and the **calendar and read-only request details** in Admin. Cloudflare Workers with one SQLite Durable Object
per chef is the only runtime it is released for. `apps/medusa` is unchanged and does not use this package.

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
| `links/product-menu.ts` | Copied unchanged |
| `workflows/create-chef-event.ts` | Copied; prices from the menu, submission keys, requests without notifications (below) |
| `api/store/{menus,experience-types,availability}/**` | Copied (GET only, as in the template) |
| `api/store/chef-events/route.ts` | Copied (POST only). `[id]/route.ts` and `[id]/initialize-cart` are not included |
| `api/admin/chef-workspace/{calendar,requests}`, `api/admin/chef-events/[id]` | Copied, **GET only**: no route changes an existing event |
| `api/admin/chef-events` | GET copied. POST creates a **pending** request only (below) |
| `api/admin/availability/**`, `workflows/save-availability.ts`, `lib/availability/initial-notice.ts` | Copied |
| `api/admin/{menus,experience-types}/**`, `workflows/*menu*`, `workflows/delete-experience-type.ts` | Copied; saves and deletions changed (below) |
| `api/admin/chef-workspace/storefront` | **New**: the store's storefront origin, to preview `/assets/...` images |
| `api/admin/chef-workspace/notifications` | **New**: whether this store sends email |
| `emails/**` | The template's layout and request email; real content and wording changed (below) |
| `providers/resend` | The template's Resend provider, for Workers: `fetch`, idempotency keys, and a failure throws |
| `subscribers/chef-event-email.ts` | From `subscribers/chef-event-requested.ts`: one email per event (below) |
| `api/middlewares.ts` | **New**: Medusa's `/admin/workflows-executions/:id/run` refuses the event-writing workflow |
| `admin/**` | The template's navigation, landing page, login, order list, Menus, Experiences, Chef Events and Settings > Availability (below) |
| `lib/admin-vite.ts` | **New**: adds `src/admin` and its dashboard overrides to an app's dashboard build |

## Changes from the template, and why

Each is a SQLite incompatibility shown by a failing run first (evidence in the pilot report), kept inside the owning
module, and behaving the same on Postgres. Recheck when CF-Medusa's SQL translation (`pg-sql.ts`) changes.

1. `modules/availability/service.ts` `saveSchedule`: `updated_at = now()` became a bound ISO timestamp.
   CF-Medusa's SQLite runtime has no `now()` ("no such function: now"). The saved row is read back through the module:
   `returning *` gives the JSON columns as text on SQLite, which broke the settings page after a save.
2. `modules/scheduling/service.ts` `overlapping_`: `set local statement_timeout = '5s'` runs only when the manager is
   Postgres ("near \"set\": syntax error" on SQLite, where a single-threaded Durable Object has no equivalent).

3. `modules/chef-event/service.ts` `readCalendarEvents`: module-service reads instead of raw SQL with `interval`
   arithmetic. Same rule: a request is in the range when its own duration (60 minutes when it has none) overlaps it.

Not changed because nothing calls them, so they still need porting: every acceptance, schedule-edit and reservation
write (raw SQL with `for update`, Postgres exclusion constraints).

## Admin

`src/admin` is built **from source** with the app's dashboard (`lib/admin-vite.ts`, used by
`cf-medusa/apps/chef-api/scripts/build-dashboard.mjs`), as the template's own Admin is. The compiled plugin Admin is
not used: it has no dashboard overrides, and the dashboard would not load its stylesheet. The pages use the
dashboard's copies of React, the router, the query client and `@medusajs/ui`.

Left out, with what they belong to: editing, accepting, rejecting and receipts of events, customized event
menus, Google Calendar status and cancellation review, the order page's payout breakdown, Social Gallery, Sous Chef.

Keep the template’s UI and behavior unless a deviation is explicitly approved. As in the template, open a
request directly from Month, Day or Agenda. The `GET /admin/chef-workspace/requests` endpoint is still available.

Differences from the template's screens:

- **Request details** show the template form's tabs and fields as recorded, with nothing to submit.
- **Availability**: the Google Calendar panel says Unavailable and has nothing to connect, and a first schedule is saved
  as `internal_only`. The rest of the page is the template's.
- **Create Chef Event** is the template's form with what the server decides shown and not entered: Total Price (from the
  menu) and Duration (from the experience) are read-only. The offered arrival times are listed under the date. Only
  active menus and catalog experiences can be chosen, because the server refuses the others ("workflow only" types, "No
  template"). Additional Charges is left out: the template's create route discarded them. A refusal shows its reason.
- **Calendar**: without a date in the URL the template made a new date at each render, which loops on the dashboard's
  React 19. The date is now taken once.

Differences in what a save does:

- **Menus save completely or not at all.** Create, edit, duplicate and price lists are each one transaction of the
  menu module. The template wrote row by row and could leave a menu without its courses.
- **What was not edited is kept**: images are sent only when the Media tab changed; a stored file reference stays with
  its image; prices of inactive experiences stay. Images can be storefront paths (`/assets/...`), which the template
  refused, and dishes without a description can be saved.
- **Deletions that would change prior requests are refused**, with the alternative (Inactive): an experience that
  requests or menu prices refer to, and a menu that requests were made for. An unused experience is soft-deleted.
  The check and the deletion are separate steps: it is not a database constraint.
- Searches take `%`, `_` and `\` literally.

## Requests created in Admin

`POST /admin/chef-events` runs the storefront's workflow, so the slot, menu, experience and price rules are the same code.

- `status` can only be `pending` (the template's route accepted all four). The workflow refuses others too, and
  Medusa's run-a-workflow route refuses the workflow itself.
- Admin must send `expectedPricePerPerson` in cents (0 only for an explicitly allowed quote). The workflow derives
  the actual price, duration and event name. A changed rate returns 409 before saving. Review the refreshed price
  and submit again. A missing or failed price lookup cannot be treated as a quote.
- Both entry paths require whole guest counts within 2 to 50 and the experience's own inclusive limits.
- Nothing is reserved or charged. `depositPaid` only records a payment made elsewhere. The chef and the calendar
  are not told about it (`withoutNotifications`).
- `acknowledgeGuest` (the form's checkbox, off by default) emails the guest an acknowledgment, and nothing else. It is
  refused while the store's email is off. Notes and Special Requirements stay on the Admin request, never in its
  acknowledgment. Only a storefront submission can include the guest's own notes in a guest copy. The subscriber
  applies this rule to stored retries as well; old deliveries with unknown origin default to private.
- An identical retry with the same submission key returns the original receipt even if the menu price has since
  changed. A different reviewed rate, deposit flag or acknowledgment choice under a saved key conflicts instead of silently
  ignoring edits.

## Request emails

A storefront request emails the guest and each of the chef's addresses. The app turns this on with
`projectConfig.chefEmail` (`lib/request-emails.ts`: sending address, recipients, Admin origin) and a notification
provider for the `email` channel. The Resend provider takes the API key as a private provider option, not a
`projectConfig` field, and posts directly to `https://api.resend.com/emails`. With email off, no email is queued
and turning it on later sends nothing for earlier requests.

- **One event per email** (`chef-event.email-requested`), written in the request's own transaction. One recipient's
  failure is retried alone, and cannot lose the request. The template sent all of them in one handler.
- **Operator stop.** If a queued email reaches the subscriber with delivery off, it fails without a delivery
  receipt. The paired Worker recognizes BullMQ's `UnrecoverableError` name and keeps the failed event and reason.
  Re-enabling does not restart that job. This is not a recall of mail the provider may already have accepted.
- **The stored notification is the message.** A retry sends the same content under the same idempotency key. One left
  `pending` by a crash is sent again: Medusa skips those and would report success.
- **Content** is what was stored: the menu and experience names, the arrival in the chef's time zone, the party, and the
  price or "To be confirmed". The template showed "Custom Menu", the server's time zone and a guessed price. Name, contact
  and response time come from the store's profile.
- **Wording.** "Bill to", the payment link step and "Thank you for choosing us" are gone: a request is not a booking,
  reserves no time and takes no payment.
- The guest's queued acknowledgment is noted in the request's existing `emailHistory` (`queuedAt`, not a delivery
  receipt), so a retry with a changed choice can be refused. No column was added.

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

**Notifications.** The request and its events are written in one transaction, so a crash leaves both or neither, and a
copy sends nothing.
