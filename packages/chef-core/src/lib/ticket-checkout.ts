/**
 * Phase 5.2D: the isolated ticket checkout. Off unless the app sets `chefTickets.checkout`, with matching payment mode,
 * and has payment settings. Even then nothing sells until a chef opens one booking's sales.
 *
 * The product stays what the acceptance made: a draft in no sales channel. No ordinary cart can hold it (guards in
 * ticket-catalog.ts and ticket-sale-guards.ts). This file makes the cart itself, with the seats and cents it worked out
 * on the server, in an unlisted channel, and without a region, so the payment provider is offered to no other cart.
 *
 * Two locks, never one inside the other the wrong way round:
 * - the acceptance's lock decides seats: starting a checkout, opening or closing sales, cancelling the booking. No
 *   payment call is made while it is held. A cart that exists holds its seats, and cancelling refuses while one does.
 * - one lock per checkout decides its payment and outcome: pay, complete, release. Stripe's own record is the referee: a
 *   payment is cancelled only if unpaid, and a cart becomes an order only once Stripe has the money or holds it.
 *
 * Every step can be repeated. The cart's ID comes from the guest's request key and the payment's operation from the
 * cart, so a retry finds what the first try made. An order that Medusa kept without its links (killed in between) is
 * found by the cart named in its binding, and finished instead of being made again.
 */
import { matchesRegistration } from './payments/connect';
import type { ILockingModule } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, MedusaError, Modules } from '@medusajs/framework/utils';
import { cancelOrderWorkflow, completeCartWorkflowId, refundPaymentWorkflow } from '@medusajs/medusa/core-flows';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import type ChefEventModuleService from '../modules/chef-event/service';
import { SCHEDULING_MODULE } from '../modules/scheduling';
import type SchedulingModuleService from '../modules/scheduling/service';
import { attemptLock } from './attempt-lock';
import { readBookingTicket, ticketSettings, type AcceptedBooking, type BookingTicketRecord } from './event-ticket';
import { paymentSettings, PROVIDER_ID } from './payments/config';
import { fromMinor, toMinor } from './payments/money';
import { checkPayments, type PaymentReport } from './payments/reconcile';
import { assertSession, EXTERNAL_REFUND } from './payments/record';
import { StripeApi } from './payments/stripe-api';
import { mailSummary, noticesOf, queueTicketMail, ticketMailSettings, type MailSummary, type TicketMail } from './ticket-mail';
import { cents, MAIL_MARK, orderIdOf, quoteSeats, readCart, readTicketSales, requestId, SALE_KEY, saleOf, sessionIn, ticketOperation, type SaleBinding, type TicketSale, type TicketSales } from './ticket-sales';

type Container = { resolve<T = any>(key: string): T };
type Booking = AcceptedBooking & { status: string; requestedDate: Date | string; timeZone?: string | null; eventType: string; [key: string]: any };
type Context = { event: Booking; ticket: BookingTicketRecord; sales: TicketSales };

const refuse = (message: string) => new MedusaError(MedusaError.Types.NOT_ALLOWED, message);
const conflict = (message: string) => new MedusaError(MedusaError.Types.CONFLICT, message);
const missing = () => new MedusaError(MedusaError.Types.NOT_FOUND, 'These tickets are not on sale.');
const log = (container: Container) => container.resolve(ContainerRegistrationKeys.LOGGER);
const link = (container: Container) => container.resolve(ContainerRegistrationKeys.LINK);
const locked = <T>(container: Container, key: string, run: () => Promise<T>) => container.resolve<ILockingModule>(Modules.LOCKING).execute(key, run);
export const checkoutLock = (cartId: string) => `chef-ticket-checkout:${cartId}`;
const ticketPayment = (container: Container, apply: boolean, sessionId: string, cartId: string) =>
  checkPayments(container, apply, new Map([[sessionId, ticketOperation(cartId)]]));

const PAID = ['succeeded', 'requires_capture'];

export const CHECKOUT_CHANNEL = 'Ticket checkout (unlisted)';
export const QUOTE_CHANGED = 'The tickets left or their price changed. Review the new total before paying.';

/** All of it, or the store sells nothing. */
export function checkoutSettings(container: Container) {
  const tickets = ticketSettings(container);
  const payments = paymentSettings(container);
  if (!tickets?.enabled || !tickets.checkout || !payments || payments.store !== tickets.tenant) return null;
  if (payments.mode ? tickets.checkout.mode !== 'stripe' || !payments.publicKey : tickets.checkout.mode !== 'fixture') return null;
  return { tenant: tickets.tenant, holdMinutes: tickets.checkout.holdMinutes, payments };
}

async function readContext(container: Container, eventId: string): Promise<Context | null> {
  const [event] = await container.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE).listChefEvents({ id: eventId }, { take: 1 }) as unknown as Booking[];
  const ticket = event && (await readBookingTicket(container, event));
  return ticket ? { event, ticket, sales: await readTicketSales(container, event, ticket) } : null;
}

/** Eligible to sell is more than a ready draft: the booking, its own confirmed time and every earlier sale must agree. */
async function saleBlock(container: Container, { event, ticket, sales }: Context): Promise<string | null> {
  if (event.status !== 'confirmed' || !event.acceptedAt || event.acceptanceToken) return 'Only a confirmed booking can sell its tickets.';
  const settings = paymentSettings(container);
  // A sandbox opening is never permission to charge real money, even before the first seat has sold.
  if (ticket.salesOpen && (ticket.salesMode !== settings?.mode || (settings?.mode && ticket.salesAccount !== settings.account))) {
    return 'The Stripe mode or account changed. Stop sales and verify the destination before opening checkout again.';
  }
  if (settings?.mode && !(await matchesRegistration(container, settings.mode, settings.account))) {
    return 'The Stripe account must match the registration for this store before selling tickets.';
  }
  if (event.depositPaid) return 'Deposit Paid is marked on this booking, so selling its full price could charge it twice.';
  if (Number(event.tipAmount ?? 0) || (Array.isArray(event.additionalCharges) && event.additionalCharges.some((c: any) => c?.status !== 'void')))
    return 'This booking has additional charges or a tip. The ticket checkout does not support them.';
  if (!(new Date(event.requestedDate).getTime() > Date.now())) return 'This event has already started.';
  const id = event.acceptanceExecution!;
  const [time] = await container.resolve<SchedulingModuleService>(SCHEDULING_MODULE).listReservations({ id }, { take: 1 });
  if (time?.owner_id !== event.id || time.attempt_id !== id || time.state !== 'confirmed') return "This booking's reserved time could not be verified.";
  if (ticket.stocked !== ticket.quantity) return 'Its tickets were withdrawn.';
  try {
    if (toMinor(ticket.unitPrice, ticket.currency) !== cents(ticket.unitPrice)) return 'The ticket checkout does not support this currency.';
  } catch {
    return 'The ticket checkout does not support this currency.';
  }
  return sales.problem;
}

// ---------------------------------------------------------------- the chef's side

async function checkoutChannel(container: Container, locationId: string): Promise<string> {
  const channels = container.resolve(Modules.SALES_CHANNEL);
  return locked(container, 'chef-ticket-channel', async () => {
    let [channel] = await channels.listSalesChannels({ name: CHECKOUT_CHANNEL }, { take: 1 });
    // Disabled: Medusa refuses to make an ordinary cart in it
    channel ??= await channels.createSalesChannels({ name: CHECKOUT_CHANNEL, description: 'Used by the ticket checkout only. Do not add products or keys.', is_disabled: true });
    const { data } = await container.resolve(ContainerRegistrationKeys.QUERY).graph({ entity: 'stock_location', fields: ['id', 'sales_channels.id'], filters: { id: locationId } });
    if (!data[0]?.sales_channels?.some((c: any) => c.id === channel.id))
      await link(container).create({ [Modules.SALES_CHANNEL]: { sales_channel_id: channel.id }, [Modules.STOCK_LOCATION]: { stock_location_id: locationId } });
    return channel.id;
  });
}

/** Opens or stops one booking's checkout. Stopping keeps every sale, and a checkout already started can still finish. */
export async function setTicketSales(container: Container, eventId: string, open: boolean, reviewedMode?: 'test' | 'live'): Promise<void> {
  const before = await readContext(container, eventId);
  if (!before) throw refuse("This booking has no ticket that can be verified as its own.");
  await locked(container, attemptLock(before.event.acceptanceExecution!), async () => {
    const now = await readContext(container, eventId);
    if (!now) throw refuse("This booking has no ticket that can be verified as its own.");
    if (open) {
      const settings = checkoutSettings(container);
      if (!settings) throw refuse('The ticket checkout is off for this store.');
      if ((settings.payments.mode === 'live' || reviewedMode) && reviewedMode !== settings.payments.mode) {
        throw refuse('Reload this booking and review the current Stripe mode before opening sales.');
      }
      const why = await saleBlock(container, now);
      if (why) throw refuse(why);
      await checkoutChannel(container, now.ticket.locationId);
    }
    if (now.ticket.salesOpen === open) return;
    const products = container.resolve(Modules.PRODUCT);
    const { metadata } = await products.retrieveProduct(now.ticket.productId);
    const settings = paymentSettings(container);
    const approval = open && settings?.mode ? { stripe_mode: settings.mode, account: settings.account } : {};
    const sales = { state: open ? 'open' : 'stopped', at: new Date().toISOString(), ...approval };
    await products.updateProducts(now.ticket.productId, { metadata: { ...metadata, chef_ticket_sales: sales } });
  });
}

export type TicketSalesSummary = {
  checkoutUrl?: string;
  stripeMode?: 'test' | 'live';
  available: boolean; open: boolean; blocked: string | null; problem: string | null; seats: { total: number; sold: number; held: number; left: number };
  currency: string; soldCents: number; leftCents: number; sales: (TicketSale & { mail: MailSummary[] })[];
  /** Whether a buyer is emailed about a new purchase and its refunds. */
  receipts: boolean;
};
const mailPayments = async (container: Container, sales: TicketSale[]): Promise<any[]> => {
  const ids = sales.filter((s) => s.mails && s.paymentId).map((s) => s.paymentId);
  return ids.length ? container.resolve(Modules.PAYMENT).listPayments({ id: ids }, { take: null, relations: ['captures'] }) : [];
};
/** For Admin. Undefined: this store has no ticket checkout and this booking no sale. */
export async function ticketSalesSummary(container: Container, eventId: string): Promise<(TicketSalesSummary & { inOrders: number }) | undefined> {
  const now = await readContext(container, eventId);
  const available = checkoutSettings(container) !== null;
  if (!now || (!available && !now.sales.sales.length && !now.ticket.salesOpen)) return undefined;
  const { sales, ticket } = now;
  const orders = sales.sales.filter((s) => s.order !== 'none' && !s.settled);
  const payments = await mailPayments(container, sales.sales);
  const blocked = await saleBlock(container, now);
  return {
    checkoutUrl: available && !blocked && ticket.salesOpen && paymentSettings(container)?.mode && ticketSettings(container)?.storefront
      ? ticketSettings(container)!.storefront + '/tickets/' + encodeURIComponent(eventId) : undefined,
    stripeMode: paymentSettings(container)?.mode, available, open: ticket.salesOpen && now.event.status === 'confirmed', blocked, problem: sales.problem,
    seats: { total: ticket.quantity, sold: sales.sold, held: sales.held, left: sales.left }, currency: ticket.currency,
    soldCents: orders.reduce((sum, s) => sum + s.cents, 0), leftCents: sales.leftCents, receipts: ticketMailSettings(container) !== null,
    sales: sales.sales.map((s) => ({ ...s, mail: mailSummary(s, payments.find((p: any) => p.id === s.paymentId)) })),
    inOrders: sales.problem ? 0 : orders.filter((s) => s.order === 'placed').reduce((sum, s) => sum + s.seats, 0),
  };
}

// ---------------------------------------------------------------- the guest's side

const isExpired = (sale: { expiresAt?: string | null }) => Boolean(sale.expiresAt && Date.parse(sale.expiresAt) <= Date.now());

/** What the unlisted page shows: no guest names, address, notes or internal IDs. Any reason not to sell is a plain 404. */
export async function ticketOffer(container: Container, eventId: string) {
  const settings = checkoutSettings(container);
  const now = settings && (await readContext(container, eventId));
  if (!now || !now.ticket.salesOpen || (await saleBlock(container, now))) throw missing();
  const { event, ticket, sales } = now;
  // An abandoned hold is released when the next guest needs it
  const lapsed = sales.sales.filter((s) => s.order === 'none' && s.payment !== 'authorized' && s.payment !== 'captured' && isExpired(s));
  const open = { left: sales.left + lapsed.reduce((n, s) => n + s.seats, 0), leftCents: sales.leftCents + lapsed.reduce((n, s) => n + s.cents, 0) };
  return {
    eventId: event.id, eventType: event.eventType, start: new Date(event.requestedDate).toISOString(), timeZone: event.timeZone ?? null, currency: ticket.currency,
    seats: { total: ticket.quantity, left: open.left }, unitCents: cents(ticket.unitPrice), holdMinutes: settings.holdMinutes, receipts: ticketMailSettings(container) !== null, simulated: !settings.payments.mode, stripeMode: settings.payments.mode,
    quotes: Array.from({ length: open.left }, (_, i) => ({ seats: i + 1, totalCents: quoteSeats(open, cents(ticket.unitPrice), i + 1)!.cents })),
  };
}

export type CheckoutState =
  | 'awaiting_payment' | 'payment_unavailable' | 'processing' | 'authorized' | 'paid' | 'partially_refunded' | 'refund_pending' | 'refunded' | 'cancelled' | 'released' | 'unresolved';
export type CheckoutView = {
  id: string; eventId: string; state: CheckoutState; ordered: boolean; reference: number | null; seats: number; totalCents: number; currency: string;
  eventType: string; start: string; timeZone: string | null; expiresAt: string | null; simulated: boolean; stripeMode?: 'test' | 'live';
  /** Observed during this check only. An authorization is neither an order nor a capture. */
  authorizationHeld?: true;
};

function stateOf(sale: TicketSale | undefined, unanswered: boolean): CheckoutState {
  if (!sale) return 'released';
  if (sale.problem || unanswered) return 'unresolved';
  if (sale.payment === 'refunded') return 'refunded';
  if (sale.order === 'none') {
    // Authorized or captured without its order: the money is known, the tickets are not made yet
    if (sale.payment === 'none') return 'payment_unavailable';
    return sale.payment === 'awaiting' ? 'awaiting_payment' : 'unresolved';
  }
  if (sale.payment === 'voided') return 'cancelled';
  if (sale.payment === 'captured') return 'paid';
  return sale.payment === 'none' || sale.payment === 'awaiting' ? 'unresolved' : sale.payment;
}

async function readCheckout(container: Container, cartId: string) {
  const [cart] = await container.resolve(Modules.CART).listCarts({ id: cartId }, { take: 1, withDeleted: true });
  const binding = saleOf(cart?.metadata);
  if (!binding || binding.cart !== cartId || binding.tenant !== ticketSettings(container)?.tenant) throw new MedusaError(MedusaError.Types.NOT_FOUND, 'There is no such ticket checkout.');
  return { binding, deleted: Boolean(cart.deleted_at) };
}

async function view(container: Container, cartId: string, unanswered = false, processing = false): Promise<CheckoutView> {
  const { binding, deleted } = await readCheckout(container, cartId);
  const now = await readContext(container, binding.event);
  const [event] = now ? [now.event] : ((await container.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE).listChefEvents({ id: binding.event }, { take: 1 })) as unknown as Booking[]);
  const sale = now?.sales.sales.find((s) => s.cartId === cartId);
  const state = deleted ? 'released' : !now || !sale ? 'unresolved' : stateOf(sale, unanswered);
  return {
    id: cartId, eventId: binding.event, state: processing && state === 'awaiting_payment' ? 'processing' : state, ordered: sale?.order === 'placed', reference: sale?.displayId ?? null,
    seats: binding.seats, totalCents: binding.cents, currency: binding.currency, eventType: event?.eventType ?? '', start: event ? new Date(event.requestedDate).toISOString() : '',
    timeZone: event?.timeZone ?? null, expiresAt: sale?.order === 'none' ? binding.expires_at : null, simulated: !binding.stripe_mode, stripeMode: binding.stripe_mode,
  };
}
export const checkoutView = (container: Container, cartId: string) => view(container, cartId);
/** The checkout a guest's browser started, when it never saw the answer. */
export const requestedCheckout = (container: Container, eventId: string, requestKey: string) => view(container, requestId(eventId, requestKey));

/** The payment of a checkout that holds its seats. One collection, one Stripe payment, however often it is asked. */
async function ensurePayment(container: Container, cartId: string): Promise<void> {
  const payments = container.resolve(Modules.PAYMENT);
  const cart = await readCart(container, cartId);
  const sale = saleOf(cart?.metadata);
  const settings = paymentSettings(container);
  if (!sale || !settings || sale.stripe_mode !== settings.mode || sale.account !== settings.account) throw conflict('This checkout belongs to another payment account.');
  if (cents(cart.total) !== sale.cents) throw conflict('The total of this checkout was changed.');
  let collection = cart.payment_collection;
  if (!collection) {
    collection = await payments.createPaymentCollections({ currency_code: sale.currency, amount: fromMinor(sale.cents, sale.currency), metadata: { [SALE_KEY]: sale } });
    await link(container).create({ [Modules.CART]: { cart_id: cartId }, [Modules.PAYMENT]: { payment_collection_id: collection.id } });
  }
  let session = sessionIn(collection);
  if (!session?.data?.id) {
    session = await payments.createPaymentSession(collection.id, {
      provider_id: PROVIDER_ID, currency_code: sale.currency, amount: fromMinor(sale.cents, sale.currency), data: {},
      context: { idempotency_key: ticketOperation(cartId), chef_lines: cart.items.map((i: any) => ({ quantity: Number(i.quantity), unitAmount: i.unit_price })) },
    });
  }
  // A try that died before Stripe's answer was saved left an empty session: Medusa would try to complete with it
  for (const other of collection.payment_sessions ?? []) if (other.id !== session.id && !other.data?.id) await payments.deletePaymentSession(other.id);
}

/**
 * Only an active hold's original browser can ask for Stripe Elements configuration. Never include it in
 * offer, cart summary, status, redirect or email. Like completion, recheck the booking after Stripe I/O.
 */
export async function stripeForHold(container: Container, eventId: string, requestKey: string) {
  const cartId = requestId(eventId, requestKey);
  return locked(container, checkoutLock(cartId), async () => {
    const settings = checkoutSettings(container)?.payments;
    if (!settings?.mode || !settings.publicKey) throw missing();
    const { binding, deleted } = await readCheckout(container, cartId);
    if (deleted || binding.request !== requestKey || binding.event !== eventId ||
        binding.stripe_mode !== settings.mode || binding.account !== settings.account) throw missing();
    const unavailable = () => conflict('Check your payment and seat hold before trying again.');
    const cart = await readCart(container, cartId);
    const collection = cart?.payment_collection;
    const session = sessionIn(collection);
    if (collection?.payment_sessions?.length !== 1 || cents(collection.amount) !== binding.cents ||
        saleOf(collection.metadata)?.cart !== cartId || session?.provider_id !== PROVIDER_ID ||
        !session.data?.id || !session.data.client_secret || !(Date.parse(binding.expires_at) > Date.now())) throw unavailable();
    const pi = await new StripeApi(settings).retrieve(session.data.id).catch(() => { throw unavailable(); });
    assertSession(settings, pi, await container.resolve(Modules.PAYMENT).retrievePaymentSession(session.id));
    if (pi.metadata.chef_operation !== ticketOperation(cartId) || pi.amount !== binding.cents || pi.currency !== binding.currency ||
        !pi.client_secret || pi.client_secret !== session.data.client_secret ||
        !['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(pi.status)) throw unavailable();

    const now = await readContext(container, eventId);
    const sale = now?.sales.sales.find((s) => s.cartId === cartId);
    if (!now || !sale || sale.problem || sale.payment !== 'awaiting' || sale.order !== 'none' || sale.settled ||
        sale.sessionId !== session.id || sale.collectionId !== collection.id || sale.cents !== binding.cents ||
        await saleBlock(container, now) || !(Date.parse(binding.expires_at) > Date.now())) throw unavailable();
    return { publicKey: settings.publicKey, account: settings.account, clientSecret: pi.client_secret,
      mode: settings.mode, expiresAt: binding.expires_at, cartId, amount: binding.cents, currency: binding.currency };
  });
}

export type StartCheckout = { eventId: string; seats: number; expectedTotalCents: number; email: string; requestKey: string };
/** Holds the seats at the total the guest was shown, then starts the payment. The same request key is the same checkout. */
export async function startCheckout(container: Container, input: StartCheckout): Promise<CheckoutView> {
  const cartId = requestId(input.eventId, input.requestKey);
  const same = async () => {
    const [cart] = await container.resolve(Modules.CART).listCarts({ id: cartId }, { take: 1, withDeleted: true });
    if (!cart) return false;
    const sale = saleOf(cart.metadata);
    if (sale?.seats !== input.seats || sale.cents !== input.expectedTotalCents || cart.email !== input.email) throw conflict('This checkout was already started with other details.');
    return true;
  };
  if (!(await same())) {
    const settings = checkoutSettings(container);
    const before = settings && (await readContext(container, input.eventId));
    if (!settings || !before?.ticket.salesOpen || before.event.status !== 'confirmed') throw missing();
    for (const s of before.sales.sales) if (s.order === 'none' && s.cartId && isExpired(s)) await checkCheckout(container, s.cartId).catch(() => undefined);
    const channel = await checkoutChannel(container, before.ticket.locationId);
    // An order being written right now briefly looks incomplete: look again before refusing a guest
    for (let attempt = 1; ; attempt++) {
      const busy = await locked(container, attemptLock(before.event.acceptanceExecution!), async () => {
        if (await same()) return null;
        const now = await readContext(container, input.eventId);
        if (!now?.ticket.salesOpen || now.event.status !== 'confirmed') throw missing();
        const why = await saleBlock(container, now);
        if (why && why === now.sales.problem && attempt < 5) return why;
        if (why) throw conflict('These tickets cannot be sold right now. Contact the chef.');
        const quote = quoteSeats(now.sales, cents(now.ticket.unitPrice), input.seats);
        if (!quote || quote.cents !== input.expectedTotalCents) throw conflict(QUOTE_CHANGED);
        const { event, ticket } = now;
        const sale: SaleBinding = {
          version: 1, ...(settings.payments.mode ? { stripe_mode: settings.payments.mode } : {}), tenant: settings.tenant, account: settings.payments.account, event: event.id, acceptance: event.acceptanceExecution!, reservation: event.acceptanceExecution!,
          product: ticket.productId, variant: ticket.variantId, cart: cartId, request: input.requestKey, seats: input.seats, cents: quote.cents, currency: ticket.currency,
          expires_at: new Date(Date.now() + settings.holdMinutes * 60_000).toISOString(),
        };
        // One write: the cart and its lines, at the server's price. It holds the seats from here on
        await container.resolve(Modules.CART).createCarts({
          id: cartId, currency_code: ticket.currency, email: input.email, sales_channel_id: channel, metadata: { [SALE_KEY]: sale, ...(ticketMailSettings(container) ? { [MAIL_MARK]: 1 } : {}) },
          items: quote.lines.map((l) => ({
            title: `${event.eventType} ticket`, product_title: `${event.eventType} ticket`, variant_title: 'Event Ticket', quantity: l.quantity, unit_price: l.unitCents / 100, is_custom_price: true,
            is_tax_inclusive: false, is_discountable: false, requires_shipping: false, product_id: ticket.productId, variant_id: ticket.variantId, variant_sku: ticket.sku,
          })),
        });
        return null;
      });
      if (!busy) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  return checkCheckout(container, cartId);
}

/** An order Medusa kept although it was killed before linking it: the same links, stock and mark, added once. */
async function finishOrder(container: Container, cartId: string, orderId: string, itemId: string, locationId: string) {
  // The lock of Medusa's own completion: it may still be writing exactly these
  await locked(container, cartId, async () => {
    const cart = await readCart(container, cartId);
    const { data } = await container.resolve(ContainerRegistrationKeys.QUERY).graph({ entity: 'order', fields: ['id', 'items.id', 'items.quantity', 'payment_collections.id'], filters: { id: orderId } });
    const [order] = data;
    if (!cart || !order) throw conflict('The order of this checkout could not be read.');
    if (!(await orderIdOf(container, cartId))) await link(container).create({ [Modules.ORDER]: { order_id: orderId }, [Modules.CART]: { cart_id: cartId } });
    if (!order.payment_collections?.length && cart.payment_collection)
      await link(container).create({ [Modules.ORDER]: { order_id: orderId }, [Modules.PAYMENT]: { payment_collection_id: cart.payment_collection.id } });
    const inventory = container.resolve(Modules.INVENTORY);
    await locked(container, itemId, async () => {
      const reserved = await inventory.listReservationItems({ line_item_id: order.items.map((i: any) => i.id) }, { take: null });
      const lost = order.items.filter((i: any) => !reserved.some((r: any) => r.line_item_id === i.id));
      if (lost.length) await inventory.createReservationItems(lost.map((i: any) => ({ line_item_id: i.id, inventory_item_id: itemId, location_id: locationId, quantity: Number(i.quantity) })));
    });
    if (!cart.completed_at) await container.resolve(Modules.CART).updateCarts(cartId, { completed_at: new Date() });
  });
}

/** Lets the seats go. The provider cancels an unpaid payment and refuses one that has, or may have, money in it. */
async function release(container: Container, cartId: string) {
  const { payment_collection: collection } = (await readCart(container, cartId)) ?? {};
  if (collection?.payments?.length) throw conflict('This checkout has a payment, so its seats were not released.');
  for (const session of collection?.payment_sessions ?? []) await container.resolve(Modules.PAYMENT).deletePaymentSession(session.id);
  // Kept as history, with its lines
  await container.resolve(Modules.CART).softDeleteCarts([cartId]);
}

/**
 * Finds out what became of a checkout and finishes it: pay again after a lost answer, complete a paid one, record what
 * Stripe did, or, unpaid and expired (or given up: `abandon`), release its seats. Never captures or refunds.
 */
export async function checkCheckout(container: Container, cartId: string, abandon = false): Promise<CheckoutView> {
  await readCheckout(container, cartId);
  return locked(container, checkoutLock(cartId), async () => {
    const { binding, deleted } = await readCheckout(container, cartId);
    if (deleted) return view(container, cartId);
    const settings = paymentSettings(container);
    const warn = (step: string, error: unknown) => log(container).warn(`[tickets] checkout ${cartId}: ${step}: ${(error as Error)?.message}`);
    const find = async () => {
      const now = await readContext(container, binding.event);
      return { now, sale: now?.sales.sales.find((s) => s.cartId === cartId) };
    };
    let { now, sale } = await find();
    if (!now || !sale || (sale.problem && !sale.interrupted) || !settings || settings.mode !== binding.stripe_mode || settings.account !== binding.account) return view(container, cartId, true);

    if (!sale.orderId) {
      if (sale.settled) return view(container, cartId);
      const ended = now.event.status !== 'confirmed';
      if (sale.payment === 'none') {
        if (abandon || ended || isExpired(sale)) await release(container, cartId);
        else if (await saleBlock(container, now)) return view(container, cartId, true);
        else await ensurePayment(container, cartId).catch((error) => warn('the payment was not started', error));
        return view(container, cartId);
      }
      const cart = await readCart(container, cartId);
      let status: string;
      try {
        const session = sessionIn(cart.payment_collection);
        const intent = await new StripeApi(settings).retrieve(session.data.id);
        const stored = await container.resolve(Modules.PAYMENT).retrievePaymentSession(session.id);
        assertSession(settings, intent, stored);
        if (intent.metadata.chef_operation !== ticketOperation(cartId)) throw conflict('This payment belongs to another checkout.');
        ({ status } = intent);
      } catch (error) {
        warn('its payment could not be read', error);
        return view(container, cartId, true);
      }
      if (status === 'processing') return view(container, cartId, false, true);
      if (!PAID.includes(status)) {
        if (abandon || ended || isExpired(sale) || status === 'canceled') await release(container, cartId).catch((error) => warn('its seats were not released', error));
        return view(container, cartId);
      }
      const { errors } = await container.resolve(Modules.WORKFLOW_ENGINE).run(completeCartWorkflowId, { input: { id: cartId }, throwOnError: false });
      if (errors?.length) warn('it was not completed', errors[0].error);
      ({ now, sale } = await find());
      // Payment arrived after the booking became ineligible. Reconcile the money, not the seats.
      // The same completion hook guards the payment workflow. A provider refund can later release the hold.
      if (!sale?.orderId) {
        if (now && sale?.sessionId && !sale.problem && await saleBlock(container, now)) {
          await ticketPayment(container, true, sale.sessionId, cartId).catch((error) => warn('its payment was not recorded', error));
          ({ sale } = await find());
        }
        // We saw funds at the provider. Even a second, failed read cannot turn that into "awaiting payment".
        const outcome = await view(container, cartId, !sale?.settled);
        if (status === 'requires_capture' && !outcome.ordered && outcome.state === 'unresolved') outcome.authorizationHeld = true;
        return outcome;
      }
    }
    if (now && sale?.orderId) {
      try {
        const linked = await orderIdOf(container, cartId);
        if (linked && linked !== sale.orderId) throw conflict('This checkout has two orders.');
        if (sale.interrupted) await finishOrder(container, cartId, sale.orderId, now.ticket.itemId, now.ticket.locationId);
        const { sale: complete } = await find();
        if (!complete?.sessionId || complete.problem || complete.orderId !== sale.orderId) return view(container, cartId, true);
        const { payments: [report] } = await ticketPayment(container, true, complete.sessionId, cartId);
        if (!report?.funds || !report.payment || report.problems.some((p) => !['awaiting_capture', 'refund_pending'].includes(p)))
          return view(container, cartId, true);
        // An email is never a reason to report this payment as unclear
        await queueTicketMail(container, complete, report).catch((error) => warn('its receipt was not queued', error));
      } catch (error) {
        warn('its payment was not recorded', error);
        return view(container, cartId, true);
      }
    }
    return view(container, cartId);
  });
}

/**
 * The order of a checkout, its payment just compared with Stripe and recorded here. Null: no order, or no settled answer
 * that a later try would change. Throws when a later try might. The caller holds the checkout's lock.
 */
export async function verifyOrderPayment(container: Container, cartId: string): Promise<{ sale: TicketSale; report: PaymentReport } | null> {
  const { binding, deleted } = await readCheckout(container, cartId);
  if (deleted) return null;
  const find = async () => (await readContext(container, binding.event))?.sales.sales.find((s) => s.cartId === cartId);
  const before = await find();
  if (!before?.orderId) return null;
  if (before.problem || !before.sessionId) throw conflict('This ticket order could not be verified.');
  const { payments: [report] } = await ticketPayment(container, true, before.sessionId, cartId);
  const sale = await find();
  if (!sale || sale.problem || sale.orderId !== before.orderId || sale.paymentId !== before.paymentId || !report?.funds || !report.payment || report.payment !== sale.paymentId ||
      report.problems.some((p) => !['awaiting_capture', 'refund_pending'].includes(p))) throw conflict('The payment of this ticket order could not be verified.');
  return { sale, report };
}
const catchUpMail = (container: Container, cartId: string) => locked(container, checkoutLock(cartId), async () => {
  const verified = await verifyOrderPayment(container, cartId);
  if (!verified) return false;
  await queueTicketMail(container, verified.sale, verified.report);
  return true;
}).catch((error) => {
  log(container).warn(`[tickets] checkout ${cartId}: its receipt was not queued: ${(error as Error)?.message}`);
  return false;
});

export type MailEvidence = { stripeMode?: 'test' | 'live'; event: Booking; sale: TicketSale; currency: string; recordedAt: Date };
// Of a refund that is on its way or not recorded here yet: the capture itself is not in doubt
const REFUND_NEWS = ['refund_pending', 'refund_not_recorded', 'refund_status_stale', 'failed_refund_recorded'];
/**
 * Stripe's own answer, asked again for every try, that this capture or refund is this order's: same store, account,
 * booking, ticket, checkout, session and payment, and Stripe's original operation. Reads only. Throws otherwise.
 */
export async function readMailEvidence(container: Container, mail: TicketMail): Promise<MailEvidence> {
  const { binding } = await readCheckout(container, mail.cartId);
  const now = await readContext(container, binding.event);
  const sale = now?.sales.sales.find((s) => s.cartId === mail.cartId);
  const settings = paymentSettings(container);
  const unverified = () => conflict('This ticket payment could not be verified, so its email was not sent.');
  if (!now || !settings || !sale?.mails || !sale.orderId || sale.displayId === null || sale.problem || !sale.sessionId || sale.paymentId !== mail.paymentId) throw unverified();
  const { payments: [report] } = await ticketPayment(container, false, sale.sessionId, mail.cartId);
  if (!report?.funds || !report.intent || report.payment !== mail.paymentId || report.funds.captured !== sale.cents || report.funds.currency !== binding.currency ||
      report.problems.some((p) => !REFUND_NEWS.includes(p))) throw unverified();
  const [payment] = await container.resolve(Modules.PAYMENT).listPayments({ id: mail.paymentId }, { take: 1, relations: ['captures', 'refunds'] });
  if (!payment) throw unverified();
  const { due, unreadable } = noticesOf(payment);
  if (unreadable || !due.some((d) => d.refundId === mail.refundId && !d.off)) throw unverified();
  let recordedAt = payment.captures[0]?.created_at;
  if (mail.refundId) {
    const refund = (await new StripeApi(settings).refunds(report.intent)).find((r) => r.id === mail.refundId);
    if (refund?.status !== 'succeeded' || refund.amount !== mail.cents || refund.currency !== binding.currency) throw unverified();
    const key = refund.metadata?.chef_operation ?? `${EXTERNAL_REFUND}${refund.id}`;
    recordedAt = payment.refunds.find((r: any) => r.idempotency_key === key)?.created_at;
  } else if (mail.cents !== report.funds.captured || !mail.key.endsWith(`/${report.intent}`)) throw unverified();
  if (!recordedAt) throw unverified();
  return { stripeMode: binding.stripe_mode, event: now.event, sale, currency: binding.currency, recordedAt: new Date(recordedAt) };
}

/** Check active sales and recover stranded notices. Leave other settled orders alone. */
export async function checkTicketSales(container: Container, eventId: string): Promise<{ unanswered: number; authorizationHolds: string[] }> {
  const now = await readContext(container, eventId);
  if (!now) throw refuse("This booking has no ticket that can be verified as its own.");
  let unanswered = 0;
  const authorizationHolds: string[] = [];
  for (const sale of now.sales.sales) {
    if (sale.settled) {
      const [payment] = await mailPayments(container, [sale]);
      if (mailSummary(sale, payment).some((m) => m.needsCheck) && (!sale.cartId || !(await catchUpMail(container, sale.cartId)))) unanswered++;
      continue;
    }
    if (!sale.cartId) {
      unanswered++;
      continue;
    }
    const result = await checkCheckout(container, sale.cartId);
    if (result.authorizationHeld) authorizationHolds.push(sale.cartId);
    if (['unresolved', 'payment_unavailable', 'processing'].includes(result.state)) unanswered++;
  }
  return { unanswered, authorizationHolds };
}

/**
 * The chef's own decision, for one order: give back all of what is left of its payment (or release an authorization), then
 * cancel it, which frees its seats. Medusa's Refund form cannot be used: it sends no key, and the provider refuses a
 * refund that a retry could repeat. The key here names the order and what was left, after reading Stripe first, so a
 * second click, a lost answer or a restart sends the same refund. A refund still on its way is not cancelled over.
 */
export async function refundTicketOrder(container: Container, eventId: string, input: { orderId: string; expectedRefundCents: number }, actor?: string): Promise<{ refund: 'none' | 'done' | 'pending' }> {
  const read = async () => (await readContext(container, eventId))?.sales.sales.find((s) => s.orderId === input.orderId);
  const first = await read();
  const unverified = () => conflict('This ticket order could not be verified. Use Check Payments first.');
  if (!first?.cartId || !first.sessionId || !first.paymentId || !first.collectionId || first.problem) throw unverified();
  const { sessionId, cartId } = first;
  return locked(container, checkoutLock(first.cartId), async () => {
    // Reconciliation can write too. The sale used to select the lock must still be the same,
    // both before checking Stripe and immediately before refunding or cancelling.
    const verified = async () => {
      const sale = await read();
      if (!sale || sale.problem || sale.cartId !== first.cartId || sale.sessionId !== sessionId ||
          sale.paymentId !== first.paymentId || sale.collectionId !== first.collectionId) throw unverified();
      return sale;
    };
    const inspect = async () => {
      await verified();
      const { payments: [report] } = await ticketPayment(container, true, sessionId, cartId).catch(() => { throw conflict('The payment could not be checked with Stripe. Nothing was refunded.'); });
      if (!report?.funds || report.payment !== first.paymentId || report.problems.some((p) => !['awaiting_capture', 'refund_pending'].includes(p))) throw conflict('The payment of this ticket order is not settled. Use Check Payments first.');
      return report;
    };
    let report = await inspect();
    const sale = await verified();
    if (sale.settled) return { refund: 'none' as const };
    let { net, refundPending } = report.funds!;
    const left = net - refundPending;
    let refunded = false;
    if (left > 0) {
      if (left !== input.expectedRefundCents) throw conflict('The amount left to refund changed. Review it before refunding.');
      await refundPaymentWorkflow(container as any).run({
        input: { payment_id: report.payment!, amount: fromMinor(left, report.funds!.currency) as any, created_by: actor, idempotency_key: `ticket-refund:${input.orderId}:${left}:${report.funds!.refundFailed}` },
      });
      refunded = true;
      report = await inspect();
      ({ net, refundPending } = report.funds!);
    }
    if (refundPending) return { refund: 'pending' as const };
    if (net !== 0) throw conflict('Stripe did not refund this order. Nothing was cancelled.');
    await verified();
    await cancelOrderWorkflow(container as any).run({ input: { order_id: input.orderId, canceled_by: actor } });
    return { refund: refunded ? ('done' as const) : ('none' as const) };
  });
}

// ---------------------------------------------------------------- before Medusa acts

/**
 * Medusa's completion of any cart with tickets, whoever asks for it (this file, a signed payment event, a route): it
 * must be a checkout made here, unchanged, for a booking that is still confirmed, and Stripe must have or hold the money.
 */
export async function requireCompletable(container: Container, cartId: string): Promise<void> {
  if (await orderIdOf(container, cartId)) return;
  const cart = await readCart(container, cartId);
  const binding = saleOf(cart?.metadata);
  const settings = paymentSettings(container);
  if (!binding || !settings) throw refuse('Booking tickets can only be bought through their own checkout.');
  const collection = cart.payment_collection;
  const session = sessionIn(collection);
  if (collection?.payment_sessions?.length !== 1 || cents(collection.amount) !== binding.cents || session?.provider_id !== PROVIDER_ID || saleOf(collection.metadata)?.cart !== cartId)
    throw conflict('This ticket checkout cannot be completed: its payment does not match.');
  const intent = await new StripeApi(settings).retrieve(session.data.id);
  assertSession(settings, intent, await container.resolve(Modules.PAYMENT).retrievePaymentSession(session.id));
  if (intent.metadata.chef_operation !== ticketOperation(cartId)) throw conflict('This payment belongs to another checkout.');
  if (!PAID.includes(intent.status)) throw refuse('This ticket checkout is not paid.');

  // Re-read after the provider call, including on signed notifications. Stop Sales closes only NEW holds.
  const now = await readContext(container, binding.event);
  const sale = now?.sales.sales.find((s) => s.cartId === cartId);
  if (!now || !sale || sale.orderId || sale.settled || sale.sessionId !== session.id || sale.collectionId !== collection.id ||
      sale.payment === 'partially_refunded' || sale.payment === 'refund_pending' || await saleBlock(container, now))
    throw conflict('This ticket checkout cannot be completed: its booking or payment could not be verified.');
}

// Direct Admin payment actions bypass Refund and Cancel. Require the very same booking, payment
// and provider operation before Medusa can start a capture or refund workflow.
export async function requireTicketPayment(container: Container, binding: SaleBinding, paymentId: string): Promise<void> {
  const now = await readContext(container, binding.event);
  const sale = now?.sales.sales.find((s) => s.cartId === binding.cart);
  if (!sale?.cartId || sale.problem || !sale.sessionId || sale.paymentId !== paymentId)
    throw conflict('This ticket payment could not be verified.');
  const { payments: [report] } = await ticketPayment(container, false, sale.sessionId, sale.cartId);
  if (report?.payment !== paymentId || !report.funds || report.problems.some((p) => !['awaiting_capture', 'refund_pending'].includes(p)))
    throw conflict('This ticket payment does not match its checkout or is not settled.');
}

/** Before Medusa cancels a ticket order: it would refund what is left on its own. The refund has to be somebody's decision. */
export async function requireCancellableOrder(container: Container, orderId: string, metadata: any): Promise<void> {
  const binding = saleOf(metadata);
  const now = binding && (await readContext(container, binding.event));
  const sale = now?.sales.sales.find((s) => s.orderId === orderId);
  if (!sale?.cartId || !sale.sessionId || !sale.paymentId || sale.problem) throw conflict('This ticket order could not be verified. Use Check Payments on its booking first.');
  const { payments: [report] } = await ticketPayment(container, false, sale.sessionId, sale.cartId).catch(() => { throw conflict('The payment could not be checked with Stripe. Nothing was changed.'); });
  const open = report?.problems.filter((p) => p !== 'awaiting_capture') ?? ['missing'];
  if (open.length || !report?.funds || report.payment !== sale.paymentId) throw conflict('The payment of this ticket order is not settled. Use Check Payments on its booking first.');
  if (report.funds!.net !== 0 || report.funds!.refundPending) throw conflict('This ticket order is paid. Refund it in full first: cancelling it does not refund the guest.');
}
