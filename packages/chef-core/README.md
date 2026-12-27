# @pabs/chef-core

The private-chef domain as a Medusa plugin, for CF-Medusa (`cf-medusa/apps/chef-api`): the single home of the chef
functionality that is ported. It holds **pending requests** (from the storefront, and created in Admin), the **menu,
experience and availability editors**, the **calendar**, the **changes a pending request allows** (edit, reschedule,
reject, cancel) and **accepting** it in Admin. Cloudflare Workers with one SQLite Durable Object
per chef is the only runtime it is released for. `apps/medusa` is unchanged and does not use this package.

Build: `../../node_modules/.bin/medusa plugin:build` (after `yarn workspaces focus medusa-root @pabs/chef-core`).
It builds against this repository's Medusa 2.22.6; CF-Medusa bundles it with its own Medusa 2.23.1
(one copy of `@medusajs/*`), as it does the product-reviews plugin.

## Contents

| Path | From `apps/medusa/src` |
| --- | --- |
| `modules/menu`, `experience-type`, `availability`, `scheduling`, `chef-event` | Copied (two changes below) |
| `modules/google-calendar-connection`, `lib/google/**`, `api/admin/google-calendar/**` | Rewritten: the connection and sign-in only (below). No sync records, watches or incidents |
| `lib/availability/{query,slots,policy-error}.ts` | Copied unchanged |
| `lib/availability/google-busy.ts` | Adapted: conflict checks (below) |
| `lib/chef-workspace/{query,private-event,contracts}.ts`, `lib/chef-event-*.ts`, `lib/acceptance-messages.ts` | Copied (smallest pieces the copied services import) |
| `links/product-menu.ts` | Copied unchanged |
| `workflows/create-chef-event.ts` | Copied; prices from the menu, submission keys, requests without notifications (below) |
| `api/store/{menus,experience-types,availability}/**` | Copied (GET only, as in the template) |
| `api/store/chef-events/route.ts` | Copied (POST only). `[id]/route.ts` and `[id]/initialize-cart` are not included |
| `api/admin/chef-workspace/{calendar,requests}` | Copied, GET only |
| `api/admin/chef-events/[id]`, `[id]/reject`, `[id]/cancel`, `[id]/accept`, `[id]/acceptance/resume`, `api/admin/chef-events/schedule-edit/**` | From the template's routes; Accept applies to pending requests; resume can also reconcile a final hold (below) |
| `workflows/change-chef-event.ts`, `modules/chef-event/changes.ts`, `lib/event-reschedule*.ts` | From `workflows/{update,reject}-chef-event.ts` and `lib/private-event-schedule/**`, rewritten for SQLite (below) |
| `api/admin/chef-events` | GET copied. POST creates a **pending** request only (below) |
| `api/admin/availability/**`, `workflows/save-availability.ts`, `lib/availability/initial-notice.ts` | Copied |
| `api/admin/{menus,experience-types}/**`, `workflows/*menu*`, `workflows/delete-experience-type.ts` | Copied; saves and deletions changed (below) |
| `api/admin/chef-workspace/storefront` | **New**: the store's storefront origin, to preview `/assets/...` images |
| `api/admin/chef-workspace/notifications` | **New**: whether this store sends email |
| `emails/**` | The template's layout, request email and rejection notice; real content and wording changed (below) |
| `providers/resend` | The template's Resend provider, for Workers: `fetch`, idempotency keys, and a failure throws |
| `subscribers/chef-event-email.ts`, `chef-event-rejection-email.ts` | From `subscribers/chef-event-{requested,rejected}.ts`: one email per event (below) |
| `api/middlewares.ts` | **New**: Medusa's `/admin/workflows-executions/:id/run` refuses the event-writing workflows |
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

4. `modules/scheduling/service.ts` `acquire`: the template relied on a PostgreSQL exclusion constraint to refuse
   overlapping reservations. SQLite has none, so the insert carries its own condition (no live reservation overlaps
   it). One statement in a single-threaded Durable Object: of competing overlapping claims exactly one is written.
   `now()` is passed in as a value. The tables and columns are unchanged (no migration).

The template's PostgreSQL acceptance steps (`claimAcceptance`, `finalizeAcceptance` and the rest, raw SQL with
`for update`) are replaced by `beginAcceptance`, `finishAcceptance` and `abortAcceptance` (below).

## Admin

`src/admin` is built **from source** with the app's dashboard (`lib/admin-vite.ts`, used by
`cf-medusa/apps/chef-api/scripts/build-dashboard.mjs`), as the template's own Admin is. The compiled plugin Admin is
not used: it has no dashboard overrides, and the dashboard would not load its stylesheet. The pages use the
dashboard's copies of React, the router, the query client and `@medusajs/ui`.

Left out, with what they belong to: receipts of events, the ticket purchase link of an accepted event, customized event
menus, Google Calendar sync and cancellation review, the order page's payout breakdown, Social Gallery, Sous Chef.

Keep the template’s UI and behavior unless a deviation is explicitly approved. As in the template, open a
request directly from Month, Day or Agenda. The `GET /admin/chef-workspace/requests` endpoint is still available.

Differences from the template's screens:

- **Request details**: a pending request is the template's form. Its date and time change through Reschedule, Reject and
  Cancel are buttons (the template cancelled through a status field), and Additional Charges are shown as recorded. Any
  other request is shown with nothing to submit, and a cancelled one says why it ended and whether an email was queued.
- **Availability**: the Google Calendar panel connects, disconnects and turns checks on or off (below), and a first
  schedule is saved as `internal_only`. The rest of the page is the template's.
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

## Changes to a pending request

| Route (`POST /admin/chef-events/...`) | Body |
| --- | --- |
| `:id` | `expectedRevision` and the changed fields |
| `:id/reject` | `expectedRevision`, `rejectionReason` (the guest reads it), `chefNotes` (private) |
| `:id/cancel` | `expectedRevision` |
| `schedule-edit/preview` | `eventId`, `date`, `slotStart`: what would change, and a signed `reference` for five minutes |
| `schedule-edit/confirm`, `schedule-edit/recover` | `reference`: saves it, or only says whether it was saved |
| `:id/accept` | `expectedRevision`, `expectedTotalPrice` (cents shown), `requestKey` (one per dialog), `emailGuest`, `chefNotes` (private) |
| `:id/acceptance/resume` | nothing: finishes an acceptance that stopped part-way |
| `:id/cancel-booking` | `expectedRevision`: cancels a confirmed booking and releases its own reservation |
| `:id/cancellation/finish` | nothing: releases the reservation of a booking whose cancellation stopped part-way |

- **Only pending requests.** There is no status field: a request can become `cancelled` by being rejected or cancelled,
  and nothing reopens or changes it afterwards. A request that an acceptance has touched is refused too.
- **The revision is the protection.** `GET /admin/chef-events/:id` returns a `revision`, a hash of the stored row. A
  change names the one it was based on. Comparing it and writing are one transaction of the chef-event module, so a
  stale tab, an old preview or a competing command gets 409 and changes nothing.
- **A repeated command writes once.** Its first run moved the revision on, so the repeat can only be answered: `replayed`
  when the request still shows that change, otherwise 409. This needs no table. The template's receipts
  (`chef_event_schedule_edit`) are PostgreSQL only and do not exist in CF-Medusa stores, which are created from the
  models. What is given up is history: after a lost answer *and* a later change, the answer is "this changed", not what
  became of the lost command. Check Result reports uncertainty if a later change superseded the move.
- **The price never follows an edit.** Guests, menu and experience can change and the total stays, unless the chef types
  another (empty is "To be confirmed"). Only fields that change are held to today's rules, so an older request with
  values that are no longer allowed can still be edited. Another experience has to be offered at the event's time.
- **Rescheduling** offers the storefront's own arrival times and checks the chosen one again when confirming.
- **After an edit**, a late copy of the guest's original submission no longer matches the request. It gets 409 with the
  code `request_updated_since`, and the storefront asks the guest not to send another.

## Accepting a request

`lib/event-acceptance.ts`. A pending request holds no time; accepting it is what reserves it.

- **Checked again when accepting:** the revision, that it is still pending and untouched, its experience, a total above
  zero and equal to the one the chef saw, that its arrival is still offered (ignoring itself) and its time zone. A
  refusal before an attempt starts writes nothing. The dialog shows the experience duration. If it differs from the
  request the chef must explicitly accept the new duration. The server checks that review (older clients can only
  accept the request's unchanged duration) and saves it with confirmation, never on a losing attempt.
- **The whole interval is protected:** preparation and travel before arrival, the experience, cleanup and travel
  after, as the storefront computes it. Both Admin and the storefront stop offering any time that overlaps it.
- **Steps**, each its own transaction: *begin* (an attempt row, and the request marked with it: from here nothing else
  can change it), *claim* (the reservation, refused if any live one overlaps), *finish* (confirmed, and the guest's
  notice queued in the same transaction), *confirm* the reservation. The attempt id comes from the event, the actor
  and the dialog's `requestKey`.
- **Only one of two overlapping requests can be accepted.** The other is refused and stays pending: the chef
  can reschedule or reject it. Adjacent times (one ends as the other begins) do not overlap; other chefs are separate
  stores.
- **Repeats and lost answers.** The same `requestKey` and body continue or answer the same attempt (`replayed`), never a
  second one. A different body with that key is 409. A new key on an accepted event is refused.
- **Stopped part-way:** Finish Acceptance (`:id/acceptance/resume`) and same-key retries check for an existing
  reservation. Without a hold, the current schedule, interval, time zone and duration must still agree. A policy
  refusal returns only that request to pending. A storage error is not a policy refusal; retry it. Medusa's locking
  service serializes settlement of the same attempt inside the store, not competing bookings across events.
  An owned hold stays protected even if the schedule changes. A confirmed event whose hold still needs the last
  transition offers Finish Acceptance without changing the booking or queuing another notice.
- **Optional draft ticket.** The app can enable drafts with `projectConfig.chefTickets.enabled`.
  Admin waits for the setting and submits `expectedTicketsEnabled`. A mismatch is 409 before any attempt or hold.
  Older clients can start bookings only with tickets off. Finish and same-key retries use the decision recorded
  on the attempt, not the current setting. Pre-ticket attempts never gain a ticket during recovery.
- Under the owned hold, `lib/event-ticket.ts` creates a single digital draft. Linking it and showing it as ready
  both require its identity, owner, quantity, variant settings, stock, currency, price and rounding to match the
  booking, without a shipping profile or sales channel. A mismatch keeps the hold or booking and requires review.
- `lib/ticket-catalog.ts` refuses ticket product updates and deletion, sales-channel additions, guest carts, and Admin
  draft orders, order edits, claims and exchanges that add a ticket, even after drafts are
  switched off. Use the Admin routes instead of raw catalog/link workflows. CSV confirmations cannot identify
  the products affected, so use individual or batch edits instead in stores with ticket drafts.
- No purchase link, deposit or deadline. The guest's notice says the chef will contact them about payment.
  Accepted events are read-only apart from cancellation of eligible, unpaid bookings (below).

## Ticket checkout (isolated; off by default)

`lib/ticket-checkout.ts` sells the seats of one confirmed booking through an unlisted page. It needs drafts on, a complete
payment setup and `projectConfig.chefTickets.checkout`; otherwise every ticket stays unsellable. Use `stripe` with a matched test or live key pair, or `fixture`
in the synthetic harness. Both use Medusa's carts, orders, links, locks and payments. The checkout stores the mode with
the account and terms. Only POST `/store/ticket-checkouts/stripe-session` for the current buyer's valid, unpaid hold
can return Elements credentials. The storefront loads Stripe.js for that account and asks the server to check settlement;
a browser confirmation is not evidence of payment.

- **Open and closed.** The chef opens one booking for a particular Stripe mode and account. A stale sandbox approval cannot open a live checkout. The product stays a draft in no public channel. Draft readiness and
  permission to sell are separate checks, and both are repeated when a checkout starts and when its cart completes.
- **One binding.** Each checkout's cart carries the store, connected account, event, acceptance, reservation, product, variant,
  request, seats, total and expiry. It is compared with the live records on every read (`lib/ticket-sales.ts`). A record that
  does not match is reported as a problem and never repaired by guessing. The cart, order and collection must carry the
  same binding. The collection links, session and payment must agree too. A missing order link can be restored from an
  unambiguous cart after interruption; a conflicting link blocks repair, refund and cancellation. Check the records
  before trying again. Matching amounts or guest names are not proof of ownership. Even if all local links agree,
  the provider's original PaymentIntent must name this cart in `chef_operation` (`ticket:<cartId>`). Missing or
  conflicting evidence blocks ticket reconciliation, capture, refund and cancellation. This is the creation
  operation on the intent, not the separate idempotency key on a refund.
- **Money.** Totals are in minor units from the accepted price. Whoever takes the last seats pays the cents that do not divide.
  The guest sends the total they saw. If it no longer applies, the answer is 409.
- **Retries.** The cart's ID comes from the event and the browser's random key, so the same request is the same checkout. The
  page sets that key in an HttpOnly cookie first, including on the next form after release. A stale form cannot create
  a second hold. The cookie can preserve a warning across reloads, never a successful payment. If the cookie is absent,
  the page explains how to enable cookies before trying again.
- **Separate facts.** The order and the payment are separate fields. An order, a redirect or an authorization is never `captured`.
- **Checking** (guest: Check payment; chef: Check Payments) asks Stripe, records what happened, finishes a stopped order and
  releases expired unpaid holds. A failed lookup counts as unanswered, even for a placed order. Admin shows last recorded
  amounts. Check Payments refreshes active sales only. On a blocked checkout, a confirmed provider authorization is
  shown as a hold without an order, not as a completed sale. Check it again after provider-side resolution.
  Cancelling the booking still verifies settled payments with the provider. A paid checkout whose booking has changed
  (deposit, extras, start time passed, cancelled or no verified time) keeps its seats held without an order. This applies to signed events too. Check Payments records the payment, never
  automatically refunds it. After a provider-side refund use Check Payments again. Stop Sales alone does not void a hold.
- **Refund and Cancel** (`:id/ticket-sales/refund`) is the only refund here, and only on the chef's confirmation. It refunds what
  is left of one order under a key made from the order and that amount, then cancels it. A pending refund keeps the order open.
  Medusa's Refund form sends no key, so the provider refuses it.
- **Ordinary routes.** `lib/ticket-sale-guards.ts` refuses changes to a ticket's cart, payment collection, order or stock through
  the standard store and Admin routes, and hooks repeat the checks inside the cart workflows.
- **Before real sales:** capture timing, deposit, fee and refund rules; a refund for a paid checkout that has no order (today only in
  Stripe itself); and a hosted sandbox trial with Stripe-delivered events.

## Ticket receipts (isolated; off by default)

`lib/ticket-mail.ts` and `lib/ticket-mail-delivery.ts` email the buyer of a ticket order one receipt per capture and one notice
per refund that succeeded. They need `chefTickets.receipts`, a complete payment setup and email. There is no new table,
ledger, provider or dependency: a notice's record is in its Medusa payment's own metadata, its message is Medusa's
stored notification, and its work is one outbox event.

- **When.** Only for a placed order whose payment has just been compared with Stripe, including the intent's original
  `chef_operation`. An order, hold, authorization, redirect or signed event is not enough alone. A void is not a refund,
  and a refund that is pending, failed, cancelled or waiting for action has no notice. Money without an order stays in
  Check Payments; its receipt follows if that same order is completed and the receipt was eligible.
- **What.** The buyer's own seats, the amount Stripe captured or refunded, the date in the chef's time zone and the order number.
  A refund notice is about that one refund and states no balance. No organizer, address, notes, other buyers, provider
  IDs or links to pay. Fixture notices say simulated, sandbox notices say test, and live notices do neither.
- **Once.** The key is the store, the connected account and the payment intent or refund: never the webhook, booking or amount.
  Orders, captures and refunds from any route queue a check (`chef-ticket.mail-check`), retried while Stripe cannot be read.
- **Every try asks again** whether it is still on, still the same buyer and still true at Stripe. A queued message is never
  retargeted: if the order's address changed, it stops. Retries send the first stored message under the same key, at most
  12 times. A try with no clear answer is `uncertain`, and is not repeated after 23 hours, when the email API may have
  forgotten the key.
- **No backfill.** A checkout is marked when it starts, only while receipts are on. Money first seen while they are off is
  recorded as `off`. The provider saves this decision with each capture and successful refund, not when an order
  finally completes or a subscriber runs. A card authorization or a pending refund does not decide it. Pass the
  effective `ticketReceipts` boolean with the payment settings, never the email provider's credentials.
  When starting a store with receipts off, call `stopDisabledTicketMail` before serving it or
  draining the outbox. This permanently stops pending notices even between attempts. An earlier acceptance stays
  accepted and a possible handoff stays uncertain. A setting the store never runs with cannot stop a notice.
  An unreadable refund list blocks delivery for that payment and prevents rollback, not store startup. The stop
  still covers recorded notices for that payment and the rest of the store. A failed write is not a completed stop.
- **Admin** shows each notice's state. `accepted` is the email API's answer, not proof of arrival. Check Payments queues what
  is missing. After an hour without progress it also checks interrupted notices, even on a fully refunded, cancelled
  order. Only unfinished records with attempts left qualify. The original key and buyer still apply; a potentially
  accepted message outside the safe retry window is closed as uncertain without sending. A final failure or
  uncertainty is not a resend action. An email never changes a payment, order, seat or reserved time.

## Payments (Stripe Connect, opt-in)

`providers/stripe-connect` is a Medusa payment provider for Stripe Connect direct charges, with `lib/payments`. The app
registers it and sets `projectConfig.chefPayments`; without that there is no provider. Only the isolated ticket
checkout uses it. The API uses `fetch`. Automated regression tests use an intercepted ledger. Separate Stripe
sandbox API checks verified direct charges, authorization/capture, application fees, refunds and abandonment before
3DS completion. The local storefront also passed real Stripe.js test-mode card decline/retry and completed 3DS
authentication on mobile Chromium. The paired Worker's `apps/chef-api/STRIPE.md` records the scope, including the distinction between
local signed replay and Stripe webhook delivery.

Optional `projectConfig.chefConnect` enables Admin onboarding for an existing Standard account via OAuth or a new US
Express account. The `stripe-connect-account` module adds `chef_stripe_registration` with an attempt, expiring OAuth
state hash and candidate account per mode. No returned Stripe tokens are persisted. Enrollment alone cannot activate
payments: the operator verifies and pins the destination. See the paired Worker's `apps/chef-api/STRIPE.md` for setup,
release checks and rollback restrictions.

- **Stripe's record decides.** Every operation first reads the payment on the store's own connected account and requires
  its store, account, session, amount, currency and fee to match the stored data. A missing field is a mismatch. The account
  comes from settings, so no stored or sent data can choose another chef's, or the platform's.
- **Money.** The currency sets the scale (a whole-dollar 145 is 14,500 cents). An unsupported currency or a part of a cent is
  refused. The fee's basis is kept on the payment: an update keeps that rule, and a per-ticket fee with a new total needs the
  ticket lines (`context.chef_lines`, which only server code can send).
- **Lost answers.** An unanswered write is settled by reading the payment again, or fails saying that it is not known. It is
  never repeated blindly. Creating accepts a stable `context.idempotency_key`. Keep and reuse the original
  session if creation succeeded. A second create fails rather than moving a recorded payment to a new session.
  Recovery only adopts an unpaid, unrecorded attempt for the same collection. The payment provider uses its
  own module's public session and payment reads, including before dispatching a signed event. An external
  session reference alone cannot authorize a capture. A refund must have a stable `idempotency_key`. Another refund is refused while Stripe has
  one that is not recorded here.
- **Price changes.** Before updating Stripe, save the exact old and requested price and fee per session in the
  existing payment collection metadata. The same Stripe update sets a fresh reference. After a lost response
  and read, an exact retry, signed event or operator reconciliation can restore the session using the pair.
  Recovery checks the original store, account, collection, session, intent, currency and fee basis. It does not
  post to Stripe. If already paid, the usual payment workflow records the payment. A missing receipt, mismatched
  terms or ambiguous ownership still requires investigation. Never start a replacement charge to fix a mismatch.
- **Separate facts.** Medusa marks a refund `succeeded` once the provider accepts it. Stripe's own status is in the payment's
  `data.refunds`, and `checkPayments` reports authorized, captured, refunded, pending, failed and net amounts from Stripe.
- **Events** come in only at Medusa's `/hooks/payment/stripe-connect_stripe-connect`. `guardPaymentEvent` checks the signature
  over the raw bytes first, because that route queues anything and answers 200. An event is only a prompt to read the payment
  now. `payment_intent.*` runs Medusa's own subscriber and workflow; refund events update refunds only.
- **Reconciliation** (`checkPayments`) compares every payment with Stripe and, when asked, records what Stripe already did. It
  never charges, captures or refunds. Its one write at Stripe cancels an unpaid payment that was never recorded here (so its
  client secret was never given out). Medusa's outbox gives up after three tries, so an empty queue proves nothing.
  Each provider intent is accounted for by its own ID. Conflicting session references stop automatic repair.
- **Two calls recording one payment at once.** Medusa prevents this with a unique index that only its Postgres migration makes.
  The SQLite port does not have it, so the provider lets one call through and `recorded_twice` reports any that exist.
- **Not here:** partial capture (Medusa does not tell a provider the amount, so Admin's is refused), disputes, live keys.

Changed from the template's provider, each with a test: a 5% fee that was 100 times too small on whole-dollar prices; an update
that replaced a per-ticket fee with a percentage; refunds that always assumed US cents; a cancellation reported as done
when the payment had succeeded; and unsigned events being accepted.

## Cancelling a confirmed booking

Cancel Booking (`:id/cancel-booking`, `lib/event-cancellation.ts`) is for a settled, unpaid pilot booking: confirmed by
an acceptance whose reservation is confirmed, with no deposit, paid charge or event menu, and no product other than its own
verified ticket with no live sale. Pending requests keep their own Cancel and Reject.

- **What it does.** Under the acceptance's lock, the event becomes `cancelled` (keeping its time, duration, price and
  acceptance), its ticket, if it has one, is withdrawn, then its own reservation (the acceptance's id, owner and attempt) is released and read back. Nothing is
  released by time range, and the event's status is never taken as proof of the release. No email is sent; the dialog
  tells the chef to contact the guest.
- **Its ticket** (`lib/ticket-withdrawal.ts`). The ticket decides, not the current setting. Before any write it must match
  the booking in every record (tenant, event, attempt, product, variant, stock item, price), be a full-stock draft, and be
  free of live sales: no open checkout or stock reservation, no order that is not both cancelled and paid back, and no payment
  that cannot be attributed to a cart or order. One stray open or captured payment stops every ticketed cancellation until it
  is settled or attributed. Unreadable records refuse too. Past ticket orders are checked with Stripe first. No money moves.
- **Withdrawn** means that same ticket, still a draft in no channel, with zero stock. The stock is written under the lock Medusa
  takes to reserve it, after looking for sales again, and read back before the time is released. The product, price and
  metadata stay as history. `ticketStatus` is `withdrawn`, `pending` or `unverified`; `timeReleased` says the other half.
- **Interrupted cancellation.** Both Finish Cancellation and repeating Cancel check for a deposit and paid extras again,
  even without a ticket. Before releasing a pending reservation, a ticket must still be provably unsold, even at zero
  stock. A new sale, hold, ambiguous payment or unreadable evidence stops recovery. Investigate rather than clearing
  the reservation or reversing a payment. A completed retry does not decide again based on later sales.
- **Lost reply.** Cancel and Finish have a 15-second request timeout. Admin waits up to three more seconds for the
  refresh, which may continue in the background. It does not resubmit automatically. Closing cannot undo a cancellation.
  Review the booking or explicitly retry. Releasing this reservation does not guarantee current availability.
- **Release status.** For cancelled bookings, `releaseStatus` is `released` only after verifying the row, owner,
  attempt and released state, and the withdrawn ticket if there was one. A live match is `pending` (`releasePending`): Finish Cancellation or the original
  command can finish it. Missing or inconsistent records are `unverified`: do not guess which row to release.
  Both pending and unverified releases block rollback (`cancelledNotReleased`). Storage errors also block it.
- **Late actions.** Finish Acceptance and a repeated Accept on a cancelled booking are refused and never hold or
  confirm the time again. A confirmation still queued or retrying is dropped: the subscriber requires the event to be
  confirmed at composing and again before handing it to Resend.
- An unfinished acceptance (confirmed, reservation still held) must be finished first.
- No schema, index or migration change: the reservation's existing `released` state and the event's status are used.

## Google Calendar conflict checks

`lib/availability/google-busy.ts` reads the chef's one connected calendar; `query.ts` and `event-acceptance.ts` use it.
The chef connects it in Settings > Availability (below). With no connection no Google request is made. Bookings are not
copied to Google: access is read-only.

- **Mode.** `google_mode: internal_only` (every first schedule) never reads Google. `required` reads it only when a
  connection exists. Only the **Calendar checks** switch changes it: saving a schedule keeps the stored mode, whatever
  an older page sends. Settings > Availability shows Off, Not connected, Connected or Needs attention, from local data.
- **The read.** `events.list` with `singleEvents=true` (recurring series expanded), up to 20 pages of 250, an 8 second
  budget and 5 seconds per page, over the full occupied interval (preparation, travel and cleanup included). Only
  `id, status, transparency, eventType, start, end, extendedProperties/private` and the calendar's time zone are
  requested: no titles, descriptions, locations or attendees. All-day items use the calendar's time zone. Timed items use their
  explicit offset or an unambiguous local time in the supplied IANA zone. Missing zones, gaps and repeated hours
  without an offset make the read incomplete. Cancelled,
  transparent and working-location items are free. Nothing from Google reaches the storefront or the logs (reason
  codes only).
- **Copies of requests.** An item is ignored only if a sync record for a pending request (or the request under review)
  names that item under the current connection and version, and the item's private properties match the app,
  request, connection ID and version. Opaque copies with missing or stale ownership data still block.
  Any other overlapping item blocks, including a personal event over a copy.
- **Browsing** is advisory: known busy times are hidden, even from a read that failed on a later page; an incomplete
  read hides nothing more and still offers the other times.
- **Accepting** asks Google once, before the acceptance begins and outside its lock. A conflict is refused (400) and an
  incomplete read (outage, timeout, refused token, bad answer, page limit, connection needing attention) is refused as
  unverified (409, **Try Again** in the dialog). Nothing is written either way. Under the lock only local data is
  compared: if the connection changed during the read, the acceptance stops before claiming time.
- **Finish Acceptance** asks Google again only when no time is held yet; a conflict or an unverified read returns the
  request to pending. Once time is held it never asks Google and never gives the hold up.
- Google can still change after the check; nothing here watches for that yet.

## Connecting Google Calendar

`modules/google-calendar-connection` owns two tables (one migration, one unique index): `chef_google_connection`, at
most one row, and `chef_google_oauth_state`, single-use sign-in attempts. It only stores: `lib/google` signs in,
seals, refreshes and locks. The app passes `projectConfig.chefGoogle` (`lib/google/config.ts`); without it nothing can
be connected.

- **Generation.** Each connect, reconnect, disconnect and restore starts a new random generation. Every write names the
  one it applies to, so late callbacks, refreshes and acceptances change nothing once it is replaced. A refresh keeps it.
- **Sign-in.** Authorization code with PKCE (S256), scope `calendar.events.readonly` only, callback
  `<PUBLIC_URL origin>/admin/google-calendar/callback` (register it exactly). An attempt lasts 10 minutes and works once,
  for the admin, origin and generation that started it. It is used up **before** the code is exchanged. The deadline
  still applies when the exchange finishes and in the transaction that stores the connection. A failed
  reconnect leaves the old connection as it was. The callback answers with a result word only, `no-store`, `no-referrer`.
- **Commands.** Disconnect and the switch name the generation and the setting's revision the page showed. Both are
  checked, under one lock, before the first write, even with checks already off. Anything outdated gets 409 and
  changes nothing. After a partial disconnect, reload the status before confirming again. Connecting never turns checks on.
- **Restore.** Before reopening a copy, the operator must invalidate earlier credentials and attempts. A required
  calendar with a missing or disconnected record is restored as needing attention, not silently treated as off.
  Reconnect or explicitly turn checks off before accepting. A store restored with no connection and checks off stays off.
- **Disconnect** turns checks off, then erases the credentials and all attempts. It does not revoke the grant at Google,
  which stores can share; Admin says so and links to the chef's Google account.
- **Refresh.** One at a time, 5 seconds at most, never inside a transaction or the acceptance lock. `invalid_grant`
  erases the credentials and needs a new sign-in; checks stay on and Accept waits. Other failures change nothing. An
  access token Google refuses is dropped, and the next try refreshes.
- **Sealing.** AES-256-GCM (Web Crypto) with fresh nonces, bound to the store, table, column, generation (or attempt) and
  key ID. Keys rotate by ID. A missing or wrong key fails closed.
- **Not workflows:** a run's input and output are journaled in the store, and these carry Google's code and state.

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
- **Outstanding guest acknowledgments:** never retarget them. Check the saved recipient and pending status before
  composing and again before handing off a new or stored copy. If either changed, permanently fail the job without
  a delivery receipt. A message already handed off might still arrive. Chef alerts and rejection notices are independent.
- **The stored notification is the message.** An eligible retry sends the same content under the same idempotency key. One left
  `pending` by a crash is sent again: Medusa skips those and would report success.
- **Content** is what was stored: the menu and experience names, the arrival in the chef's time zone, the party, and the
  price or "To be confirmed". The template showed "Custom Menu", the server's time zone and a guessed price. Name, contact
  and response time come from the store's profile.
- **Wording.** "Bill to", the payment link step and "Thank you for choosing us" are gone: a request is not a booking,
  reserves no time and takes no payment.
- The guest's queued acknowledgment is noted in the request's existing `emailHistory` (`queuedAt`, not a delivery
  receipt), so a retry with a changed choice can be refused. No column was added.
- **Rejecting emails the guest** the chef's reason, once, as its own event (`chef-event.rejection-email-requested`) written
  with the rejection. The template also printed the chef's private notes; here they, Notes and Special Requirements are
  not passed to the email. The route answers `guestEmail: "queued"` or, with email off, `"off"`: neither says it
  arrived. Edits, reschedules and cancellations email nobody, as in the template. Save or discard edits
  before Reject or Cancel. The confirmation names the saved recipient when email is enabled.
- **Accepting emails the guest** a confirmation, once, as its own event (`chef-event.acceptance-email-requested`)
  written with the acceptance, with the same answer `guestEmail: "queued"` or `"off"`. It holds the date and time in the
  chef's zone, experience, menu, party, location and total. The chef's notes, Notes and Special Requirements are not
  passed to it. It is checked against the confirmed event and its saved recipient before composing and handoff.
- A guest acknowledgment that is first written after the chef edited the request leaves out Notes and Special
  Requirements, as they may no longer be the guest's words. An eligible retry keeps the original content.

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
