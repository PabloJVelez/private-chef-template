/**
 * Unlisted checkout for one booking. Stripe Elements loads only for a verified, active Stripe hold.
 * Check payment reads the provider via Medusa. Browser responses never mark orders paid.
 *
 * The browser gets a random key before it sends anything, in an HttpOnly cookie, and the store finds the checkout by it:
 * a closed tab or a lost answer comes back to the same checkout. The total sent is the one shown, and the store refuses
 * it if it no longer applies.
 */
import { Button } from '@app/components/common/buttons/Button';
import { TicketSummary, ticketActionClass } from '@app/components/tickets/TicketSummary';
import { Container } from '@app/components/common/container/Container';
import {
  checkTicketCheckout,
  prepareStripeHold,
  fetchTicketCheckout,
  fetchTicketOffer,
  startTicketCheckout,
  TicketCheckoutRefused,
  type TicketCheckout,
} from '@libs/util/server/data/ticket-checkout.server';
import { isMedusaTransportError } from '@libs/util/server/medusa-transport.server';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { createCookie, data, Form, redirect, useActionData, useFetcher, useLoaderData, useNavigation, useSubmit } from 'react-router';

// Not limited to this page's path: the router reads its data from `<page>.data`, which such a cookie does not reach
const cookieFor = (eventId: string, request: Request) =>
  createCookie(`ticket_${eventId}`, {
    path: '/tickets', httpOnly: true, sameSite: 'lax', secure: new URL(request.url).protocol === 'https:', maxAge: 7 * 86_400,
  });
const EVENT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const KEY = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// Old cookies hold just a key. A check can also leave a caution for the redirect and reloads:
// a local GET cannot prove what happened at the provider. Never take a success state from the browser.
type Attempt = { key: string; caution?: 'processing' | 'unresolved'; ordered?: boolean };
async function readAttempt(cookie: ReturnType<typeof cookieFor>, request: Request): Promise<Attempt | null> {
  const value = await cookie.parse(request.headers.get('cookie'));
  const key = typeof value === 'string' ? value : value?.key;
  if (typeof key !== 'string' || !KEY.test(key)) return null;
  return value.caution === 'processing' || value.caution === 'unresolved'
    ? { key, caution: value.caution, ordered: value.ordered === true } : { key };
}
function attemptFor(key: string, checkout: TicketCheckout): Attempt {
  return checkout.state === 'processing' || checkout.state === 'unresolved'
    ? { key, caution: checkout.state, ordered: checkout.ordered } : { key };
}
const notFound = () => new Response('Not found', { status: 404 });
const StripeTicketPayment = lazy(() => import('@app/components/tickets/StripeTicketPayment'));
const PRIVATE = { 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };

export const meta: MetaFunction = () => [{ title: 'Event tickets' }, { name: 'robots', content: 'noindex, nofollow' }];
export const headers = () => PRIVATE;

const unavailable = (error: unknown) => {
  if (isMedusaTransportError(error)) return new Response(error.message, { status: 503, statusText: 'Store unavailable' });
  return error;
};

export const loader = async ({ request, context, params }: LoaderFunctionArgs) => {
  const eventId = params.eventId ?? '';
  if (!EVENT_ID.test(eventId)) throw notFound();
  try {
    const cookie = cookieFor(eventId, request);
    const attempt = await readAttempt(cookie, request);
    const checkout = attempt && await fetchTicketCheckout(context, eventId, attempt.key);
    // A newly recorded order or refund supersedes a pending hold. An unanswered check on an
    // existing order must not turn back into a confident "paid" just because it was paid last time.
    if (attempt?.caution && checkout && checkout.ordered === attempt.ordered &&
        !['released', 'refunded', 'cancelled', 'unresolved'].includes(checkout.state)) {
      checkout.state = attempt.caution;
    }
    // A finished or running checkout stays readable after sales stop
    const offer = checkout && checkout.state !== 'released' ? null : await fetchTicketOffer(context, eventId);
    if (!offer && !checkout) throw notFound();
    // A key is used for one checkout. After a released one, the next needs its own; the page still shows what happened
    const key = attempt && !(checkout && offer) ? attempt.key : crypto.randomUUID();
    const next = checkout && !offer ? attemptFor(key, checkout) : { key };
    return data({ offer, checkout, requestKey: key }, { headers: { ...PRIVATE, 'set-cookie': await cookie.serialize(next) } });
  } catch (error) {
    throw unavailable(error);
  }
};

export const action = async ({ request, context, params }: ActionFunctionArgs) => {
  const eventId = params.eventId ?? '';
  if (!EVENT_ID.test(eventId)) throw notFound();
  const cookie = cookieFor(eventId, request);
  const form = await request.formData();
  const intent = form.get('intent');
  const here = `/tickets/${eventId}`;
  try {
    const attempt = await readAttempt(cookie, request);
    if (intent === 'stripe') {
      // Do not serve credentials in GET responses or on a stale tab's new checkout.
      if (!attempt || attempt.key !== form.get('requestKey') || attempt.caution ||
          (request.headers.has('origin') && request.headers.get('origin') !== new URL(request.url).origin)) {
        return data({ error: 'Reload this page to check your current hold.' }, { status: 409, headers: PRIVATE });
      }
      const stripe = await prepareStripeHold(context, eventId, attempt.key);
      if (!stripe) return data({ error: 'Check your payment or reload your hold.' }, { status: 409, headers: PRIVATE });
      return data({ stripe }, { headers: PRIVATE });
    }
    if (intent === 'start') {
      const seats = Number(form.get('seats'));
      const quoted = Number(form.get(`total-${seats}`));
      const requestKey = String(form.get('requestKey') ?? '');
      if (!attempt) {
        return data({ error: 'Enable cookies for this site and reload so we can recover your seats if the connection drops. This request did not hold any seats.' }, { status: 409 });
      }
      if (attempt.key !== requestKey) {
        return data({ error: 'This form is out of date. Reload to check your seats before trying again.' }, { status: 409 });
      }
      const checkout = await startTicketCheckout(context, { eventId, seats, expectedTotalCents: quoted, email: String(form.get('email') ?? ''), requestKey });
      if (!checkout) throw notFound();
      return redirect(here, { headers: { 'set-cookie': await cookie.serialize(attemptFor(requestKey, checkout)) } });
    }
    if (intent === 'forget') return redirect(here, { headers: { 'set-cookie': await cookie.serialize('', { maxAge: 0 }) } });
    if (attempt && (intent === 'check' || intent === 'abandon')) {
      const checkout = await fetchTicketCheckout(context, eventId, attempt.key);
      if (checkout) {
        const checked = await checkTicketCheckout(context, checkout.id, intent);
        if (!checked) throw notFound();
        return redirect(here, { headers: { 'set-cookie': await cookie.serialize(attemptFor(attempt.key, checked)) } });
      }
    }
    return data({ error: 'This checkout was not found in this browser.' }, { status: 400 });
  } catch (error) {
    if (error instanceof Response) throw error;
    if (intent === 'stripe') return data({ error: 'Unable to open card payment. Check your payment or seat hold.' }, { status: 409, headers: PRIVATE });
    if (error instanceof TicketCheckoutRefused) return data({ error: error.message }, { status: 409 });
    if (isMedusaTransportError(error)) throw unavailable(error);
    console.error('Ticket checkout failed:', (error as Error)?.message);
    // The seats may be held already: the same form repeats the same request
    return data({ error: 'We could not confirm the result. Try again: the same request is never charged or booked twice.' }, { status: 502 });
  }
};

const money = (cents: number, currency: string) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: currency.toUpperCase() });
const when = (iso: string, timeZone: string | null) =>
  new Date(iso).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone: timeZone ?? 'UTC' });

const STATE: Record<TicketCheckout['state'], { title: string; text: string }> = {
  awaiting_payment: { title: 'Your seats are held', text: 'Payment has not been confirmed. Check payment before giving up your seats.' },
  payment_unavailable: { title: 'Your seats are held', text: 'The payment could not be started. Check again in a moment.' },
  processing: { title: 'Your payment is processing', text: 'Your seats stay held. Check again in a moment.' },
  authorized: { title: 'Your seats are booked', text: 'Your payment is authorized. It has not been charged yet.' },
  paid: { title: 'Your seats are booked and paid', text: 'There is nothing more to do.' },
  partially_refunded: { title: 'Part of your payment was refunded', text: 'Your order is still recorded.' },
  refund_pending: { title: 'Your refund is on its way', text: 'It has not arrived yet.' },
  refunded: { title: 'Your payment was refunded', text: 'Contact your chef if you did not expect this.' },
  cancelled: { title: 'Your order was cancelled', text: 'Your card authorization was released. You were not charged.' },
  released: { title: 'Your held seats were released', text: 'You were not charged. Choose seats again below.' },
  unresolved: { title: 'We are still confirming your payment', text: 'Do not pay again. Check again in a moment, or contact your chef.' },
};
const CHECKABLE = ['awaiting_payment', 'payment_unavailable', 'processing', 'unresolved', 'authorized', 'refund_pending'];

export default function TicketsPage() {
  const { offer, checkout, requestKey } = useLoaderData<typeof loader>();
  const result = useActionData<{ error?: string }>();
  const payment = useFetcher<{ stripe?: import('@libs/util/server/data/ticket-checkout.server').StripeHold; error?: string }>();
  const submit = useSubmit();
  const [confirming, setConfirming] = useState(false);
  const stripe = payment.data?.stripe;
  const current = checkout && stripe && stripe.cartId === checkout.id && stripe.amount === checkout.totalCents &&
    stripe.mode === checkout.stripeMode && stripe.currency === checkout.currency ? stripe : null;
  const busy = useNavigation().state !== 'idle' || payment.state !== 'idle' || confirming;
  const [seats, setSeats] = useState(1);
  // A choice made before the scripts loaded is already in the form: the total shown has to follow it
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => { if (select.current) setSeats(Number(select.current.value)); }, []);
  const about = offer ?? checkout!;
  const chosen = offer?.quotes.find((q) => q.seats === seats) ?? offer?.quotes[0];

  const fieldClass = 'w-full rounded-lg border-primary-300 bg-white px-4 py-3 text-primary-900 hover:border-primary-500 focus:border-primary-700 focus:ring-primary-700';

  return (
    <Container className="py-8 text-primary-900 md:py-12 lg:py-16">
      <div className="mx-auto max-w-xl space-y-6">
        <header className="text-center">
          <h1 className="mb-4 font-italiana text-4xl md:text-5xl">Event tickets</h1>
          <p className="break-words text-lg font-semibold">{about.eventType.replace(/_/g, ' ')}</p>
          <p className="text-primary-600">{when(about.start, about.timeZone)}</p>
        </header>
        {about.stripeMode !== 'live' && <p role="note"  className="rounded-lg border border-primary-200 bg-primary-50 p-4 text-sm text-primary-800">
          {about.stripeMode === 'test' ? <><strong>Stripe sandbox.</strong> Use a Stripe test card only. No real money moves.</> :
            <><strong>Test checkout.</strong> Payments are simulated: do not enter card details anywhere, and nothing is charged.</>}
        </p>}
        {result?.error && (
          <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800">{result.error}</p>
        )}

        {checkout && (
          <section aria-label="Your tickets" aria-live="polite" className="space-y-4 rounded-lg border border-primary-200 bg-white p-5 sm:p-6">
            <div>
              <h2 className="mb-1 text-xl font-semibold">{STATE[checkout.state].title}</h2>
              <p className="text-primary-600">{STATE[checkout.state].text}</p>
            </div>
            <TicketSummary label={checkout.state === 'released' ? 'Released seats' : 'Ticket summary'}>
              <p className="flex flex-wrap items-baseline justify-between gap-2">
                <span>{checkout.seats} {checkout.seats === 1 ? 'seat' : 'seats'}{checkout.state === 'released' && ' released'}</span>
                <strong className="text-xl">{money(checkout.totalCents, checkout.currency)}</strong>
              </p>
              {checkout.reference ? <p>Order #{checkout.reference}</p> : null}
            </TicketSummary>
            {checkout.stripeMode && checkout.state === 'awaiting_payment' && !checkout.ordered && (
              current ? (
                <Suspense fallback={<p>Loading secure payment…</p>}>
                  <StripeTicketPayment key={current.cartId} hold={current} amount={money(checkout.totalCents, checkout.currency)}
                    busy={busy} setConfirming={setConfirming} onCheck={() => submit({ intent: 'check' }, { method: 'post' })} />
                </Suspense>
              ) : (
                <payment.Form method="post">
                  <input name="requestKey" type="hidden" value={requestKey} />
                  <Button type="submit" name="intent" value="stripe" variant="primary" size="lg" className={ticketActionClass} disabled={busy}>
                    {payment.state !== 'idle' ? 'Opening secure payment…' : 'Continue to Stripe'}
                  </Button>
                  {payment.data?.error && <p role="alert">{payment.data.error}</p>}
                </payment.Form>
              )
            )}
            <Form method="post" className="space-y-3">
              {CHECKABLE.includes(checkout.state) && (
                <Button type="submit" name="intent" value="check" variant="primary" size="lg" className={ticketActionClass} disabled={busy}>
                  {busy ? 'Checking…' : 'Check payment'}
                </Button>
              )}
              {(checkout.state === 'awaiting_payment' || checkout.state === 'payment_unavailable') && (
                <Button type="submit" name="intent" value="abandon" className="w-full !rounded-lg" disabled={busy}>
                  Give up these seats
                </Button>
              )}
              {checkout.ordered && !CHECKABLE.includes(checkout.state) && (
                <Button type="submit" name="intent" value="forget" variant="primary" size="lg" className={ticketActionClass} disabled={busy}>
                  Buy more seats
                </Button>
              )}
            </Form>
          </section>
        )}

        {offer && offer.seats.left === 0 && (
          <p className="rounded-lg border border-primary-200 bg-white p-5 text-center font-semibold">No seats are left.</p>
        )}
        {offer && chosen && (
          <Form method="post" className="space-y-5 rounded-lg border border-primary-200 bg-white p-5 sm:p-6">
            <input type="hidden" name="requestKey" value={requestKey} />
            {offer.quotes.map((q) => <input key={q.seats} type="hidden" name={`total-${q.seats}`} value={q.totalCents} />)}
            <noscript><style>{'[data-scripted]{display:none}'}</style></noscript>
            <TicketSummary label="Current quote">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>Seats left</span>
                <strong>{offer.seats.left} of {offer.seats.total}</strong>
              </p>
              <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>Price per seat</span>
                <strong>{money(offer.unitCents, offer.currency)}</strong>
              </p>
              <div data-scripted className="border-t border-accent-200 pt-3" aria-live="polite">
                <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-lg font-semibold">
                  Total: <strong className="text-xl">{money(chosen.totalCents, offer.currency)}</strong>
                </p>
                {chosen.totalCents !== chosen.seats * offer.unitCents && (
                  <p className="mt-2 text-sm">The last seats include the {money(chosen.totalCents - chosen.seats * offer.unitCents, offer.currency)} that did not divide evenly.</p>
                )}
              </div>
            </TicketSummary>
            <label className="block">
              <span className="mb-1 block font-medium text-primary-700">Seats</span>
              <select ref={select} name="seats" value={chosen.seats} onChange={(e) => setSeats(Number(e.target.value))} className={`${fieldClass} pr-9 font-semibold`}>
                {offer.quotes.map((q) => <option key={q.seats} value={q.seats}>{`${q.seats} ${q.seats === 1 ? 'seat' : 'seats'}, ${money(q.totalCents, offer.currency)}`}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-medium text-primary-700">Email</span>
              <input name="email" type="email" required maxLength={254} autoComplete="email" className={fieldClass} />
            </label>
            <Button type="submit" name="intent" value="start" variant="primary" size="lg" className={ticketActionClass} disabled={busy}>
              {busy ? 'Holding seats…' : 'Hold these seats'}
            </Button>
            <p className="text-sm text-primary-600">Your seats are held for {offer.holdMinutes} minutes. {offer.receipts ? (offer.stripeMode === 'live' ? 'A receipt will be emailed after payment.' : 'A test receipt is emailed to this address after payment.') : 'No email is sent.'}</p>
          </Form>
        )}
      </div>
    </Container>
  );
}
