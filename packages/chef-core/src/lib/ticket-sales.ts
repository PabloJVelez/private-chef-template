/**
 * Phase 5.2D: what has been sold, held and paid of one booking's tickets, read from Medusa's own records.
 *
 * There is no ledger of its own. A checkout is a Medusa cart of tickets, and holds its seats from the moment it exists;
 * a sale is the order that cart became. Both carry the same `chef_ticket_sale` binding in their metadata (tenant,
 * connected account, booking, acceptance, reservation, product, variant, seats and cents), and Medusa's standard links
 * join cart, order and payment collection. A ticket line without a matching binding was not made here: it is reported,
 * and nothing is sold or released on top of it.
 *
 * An order is not a payment. Ordered, authorized, captured, refunded and unresolved are separate facts, and only
 * Medusa's payment records, checked against Stripe by payments/reconcile.ts, decide which one is true.
 */
import { createHash } from 'node:crypto';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { CHEF_EVENT_MODULE } from '../modules/chef-event';
import { ticketPrice, ticketSettings, type AcceptedBooking, type BookingTicketRecord } from './event-ticket';
import { paymentSettings, PROVIDER_ID } from './payments/config';
import { isRefundRecord, type PaymentData } from './payments/record';

type Container = { resolve: (key: string) => any };

export type SaleLine = { quantity: number; unitCents: number };
export type SaleBinding = {
  version: 1; stripe_mode?: 'test' | 'live'; tenant: string; account: string; event: string; acceptance: string; reservation: string; product: string; variant: string;
  cart: string; request: string; seats: number; cents: number; currency: string; expires_at: string;
};
/** Of the payment, whatever the order says. `none`: no payment was started. */
export type SalePayment = 'none' | 'awaiting' | 'authorized' | 'captured' | 'partially_refunded' | 'refund_pending' | 'refunded' | 'voided' | 'unresolved';
export type TicketSale = {
  cartId: string | null; orderId: string | null; displayId: number | null;
  order: 'none' | 'placed' | 'cancelled';
  seats: number; cents: number; email: string | null; expiresAt: string | null;
  sessionId: string | null; paymentId: string | null; collectionId: string | null; payment: SalePayment;
  /** Captured and not refunded, as recorded here. */
  paidCents: number;
  /** The records do not agree. Never sold on top of, never released. */
  problem: string | null;
  /** That problem is only an order Medusa kept without its links, stock or mark: ticket-checkout.ts finishes it. */
  interrupted: boolean;
  /** Over: cancelled (or never ordered) and no money is held, kept or on its way. Its seats are free again. */
  settled: boolean;
  /** Started while receipts were on (ticket-mail.ts). Only such a purchase is ever emailed about. */
  mails: boolean;
};
export type TicketSales = { sales: TicketSale[]; sold: number; held: number; left: number; leftCents: number; problem: string | null };

export const requestId = (eventId: string, requestKey: string) => `cart_ticket_${createHash('sha256').update(`${eventId}\n${requestKey}`).digest('hex').slice(0, 32)}`;
// The provider records this separately from Medusa's cart/collection links and binding metadata.
export const ticketOperation = (cartId: string) => `ticket:${cartId}`;
export const SALE_KEY = 'chef_ticket_sale';
/** On the cart, beside the binding and never part of it: an older build ignores it. */
export const MAIL_MARK = 'chef_ticket_mail';
export const cents = (amount: unknown) => Math.round(Number(amount ?? 0) * 100);
export const saleOf = (metadata: any): SaleBinding | null => (metadata?.[SALE_KEY]?.version === 1 ? metadata[SALE_KEY] : null);
const query = (container: Container) => container.resolve(ContainerRegistrationKeys.QUERY);
const unique = <T>(values: T[]) => [...new Set(values)];
const linesTotal = (items: any[]) => items.reduce((sum, i) => sum + cents(i.unit_price) * Number(i.quantity), 0);
const linesSeats = (items: any[]) => items.reduce((sum, i) => sum + Number(i.quantity), 0);

const PAYMENT_FIELDS = ['id', 'amount', 'currency_code', 'metadata', 'payment_sessions.id', 'payment_sessions.status', 'payment_sessions.provider_id', 'payment_sessions.data',
  'payment_sessions.payment_collection_id', 'payment_sessions.amount', 'payment_sessions.currency_code',
  'payments.id', 'payments.payment_session_id', 'payments.payment_collection_id', 'payments.provider_id', 'payments.amount', 'payments.currency_code', 'payments.canceled_at', 'payments.data', 'payments.captures.amount', 'payments.refunds.amount'];
const CART_FIELDS = ['id', 'email', 'completed_at', 'currency_code', 'sales_channel_id', 'metadata', 'total', 'items.id', 'items.variant_id', 'items.product_id', 'items.quantity',
  'items.unit_price', 'items.tax_lines.id', 'items.adjustments.id', 'shipping_methods.id', 'credit_lines.amount', ...PAYMENT_FIELDS.map((f) => `payment_collection.${f}`)];
const ORDER_FIELDS = ['id', 'display_id', 'email', 'currency_code', 'canceled_at', 'status', 'metadata', 'total', 'items.id', 'items.variant_id', 'items.quantity', 'items.unit_price',
  'shipping_methods.id', 'credit_lines.amount', ...PAYMENT_FIELDS.map((f) => `payment_collections.${f}`)];

export async function readCart(container: Container, id: string): Promise<any | undefined> {
  const { data } = await query(container).graph({ entity: 'cart', fields: CART_FIELDS, filters: { id } });
  return data[0];
}
export async function orderIdOf(container: Container, cartId: string): Promise<string | null> {
  const { data } = await query(container).graph({ entity: 'order_cart', fields: ['order_id'], filters: { cart_id: cartId } });
  return data[0]?.order_id ?? null;
}

/** A retry can leave an empty session beside the one Stripe knows. */
export const sessionIn = (collection: any) => (collection?.payment_sessions ?? []).find((s: any) => s.data?.id) ?? collection?.payment_sessions?.[0];

const paidOf = (collection: any): number => (collection?.payments ?? []).reduce((sum: number, p: any) =>
  sum + (p.captures ?? []).reduce((n: number, c: any) => n + cents(c.amount), 0) - (p.refunds ?? []).reduce((n: number, r: any) => n + cents(r.amount), 0), 0);

function paymentOf(collection: any, total: number, ordered: boolean): SalePayment {
  const payments = collection?.payments ?? [];
  const sessions = collection?.payment_sessions ?? [];
  if (payments.length > 1) return 'unresolved';
  const [payment] = payments;
  // An order whose payment was never recorded: Stripe may well have the money
  if (!payment) return ordered ? 'unresolved' : sessions.some((s: any) => s.data?.id) ? 'awaiting' : 'none';
  const sum = (rows: any[] | undefined) => (rows ?? []).reduce((all, r) => all + cents(r.amount), 0);
  const [captured, refunded] = [sum(payment.captures), sum(payment.refunds)];
  if (!captured) return payment.canceled_at ? 'voided' : 'authorized';
  if (captured !== total || payment.canceled_at || refunded > captured) return 'unresolved';
  const history = (payment.data as PaymentData | undefined)?.refunds;
  if (!Array.isArray(history) || !history.every(isRefundRecord)) return 'unresolved';
  if (!refunded) return 'captured';
  if (history.some((r) => ['pending', 'requires_action'].includes(r.status))) return 'refund_pending';
  return refunded === captured ? 'refunded' : 'partially_refunded';
}

/** Whether a cart or order is exactly what its binding says, for this very ticket. */
function mismatch(container: Container, ticket: BookingTicketRecord, event: AcceptedBooking, sale: SaleBinding | null, row: any, cartId: string | null): string | null {
  const account = paymentSettings(container)?.account;
  if (!sale) return 'it was not made by the ticket checkout';
  if (!sale.request || sale.cart !== requestId(event.id, sale.request) || row.currency_code !== sale.currency ||
      !Number.isSafeInteger(sale.seats) || sale.seats < 1 || !Number.isSafeInteger(sale.cents) || sale.cents < 1)
    return 'its checkout identity or currency was changed';
  if (sale.tenant !== ticketSettings(container)?.tenant || sale.event !== event.id || sale.acceptance !== event.acceptanceExecution || sale.reservation !== event.acceptanceExecution ||
    sale.product !== ticket.productId || sale.variant !== ticket.variantId || sale.currency !== ticket.currency || (cartId && sale.cart !== cartId)) return 'it belongs to another booking or acceptance';
  if (account && (sale.account !== account || sale.stripe_mode !== paymentSettings(container)?.mode)) return 'it was started on another payment account';
  const items = row.items ?? [];
  // Medusa writes each refund of an order as a credit line, which lowers its total. Nothing else may
  const credited = (row.credit_lines ?? []).reduce((sum: number, l: any) => sum + cents(l.amount), 0);
  const refunded = (row.payment_collections ?? []).flatMap((c: any) => c.payments ?? []).flatMap((p: any) => p.refunds ?? []).reduce((sum: number, r: any) => sum + cents(r.amount), 0);
  if (!items.length || items.some((i: any) => i.variant_id !== ticket.variantId || i.tax_lines?.length || i.adjustments?.length) || row.shipping_methods?.length || credited > refunded ||
    linesSeats(items) !== sale.seats || linesTotal(items) !== sale.cents || cents(row.total) + credited !== sale.cents) return 'its tickets or total were changed';
  return null;
}

const BINDING_FIELDS: (keyof SaleBinding)[] = [
  'version', 'stripe_mode', 'tenant', 'account', 'event', 'acceptance', 'reservation', 'product', 'variant', 'cart', 'request', 'seats', 'cents', 'currency', 'expires_at',
];
const matches = (sale: SaleBinding, other: SaleBinding | null) => other && BINDING_FIELDS.every((key) => sale[key] === other[key]);
const LINK_CONFLICT = 'its order, checkout and payment records do not agree';

/** Missing links after a crash can be filled from the original cart. A different owner is never repairable.
 * Check both ends of the links: a singular cart.payment_collection can hide another link to the same collection. */
async function saleLinks(container: Container, cartIds: string[], orderIds: string[], collectionIds: string[]) {
  const rows = async (entity: string, fields: string[], key: string, ids: string[]) =>
    ids.length ? (await query(container).graph({ entity, fields, filters: { [key]: ids } })).data as Record<string, string>[] : [];
  const [byCart, byOrder, cartPayments, paymentCarts, paymentOrders] = await Promise.all([
    rows('order_cart', ['cart_id', 'order_id'], 'cart_id', cartIds),
    rows('order_cart', ['cart_id', 'order_id'], 'order_id', orderIds),
    rows('cart_payment_collection', ['cart_id', 'payment_collection_id'], 'cart_id', cartIds),
    rows('cart_payment_collection', ['cart_id', 'payment_collection_id'], 'payment_collection_id', collectionIds),
    rows('order_payment_collection', ['order_id', 'payment_collection_id'], 'payment_collection_id', collectionIds),
  ]);
  const conflicts = (rows: Record<string, string>[], from: string, id: string, to: string, expected?: string) => {
    const links = rows.filter((row) => row[from] === id);
    return links.length > 1 || links.some((row) => row[to] !== expected);
  };
  return {
    linked: (cart: string) => byCart.find((l) => l.cart_id === cart)?.order_id,
    conflict: (cart: string, order?: string, collection?: string) =>
      conflicts(byCart, 'cart_id', cart, 'order_id', order) ||
      (order && conflicts(byOrder, 'order_id', order, 'cart_id', cart)) ||
      conflicts(cartPayments, 'cart_id', cart, 'payment_collection_id', collection) ||
      (collection && (conflicts(paymentCarts, 'payment_collection_id', collection, 'cart_id', cart) ||
        conflicts(paymentOrders, 'payment_collection_id', collection, 'order_id', order))),
  };
}

/** A collection belongs to this sale only if the session and any recorded payment do too.
 * A cart may still be starting. An order can lack a payment after a crash, but never its original session. */
function paymentProblem(sale: SaleBinding, cart: any, links: Awaited<ReturnType<typeof saleLinks>>, order?: any): string | null {
  const collection = cart.payment_collection;
  const linked = order?.payment_collections ?? [];
  if (links.conflict(cart.id, order?.id, collection?.id) || linked.length > 1 || (linked.length && linked[0].id !== collection?.id))
    return LINK_CONFLICT;
  if (!collection) return order ? LINK_CONFLICT : null;
  const correctTotal = (row: any) => row.currency_code === sale.currency && cents(row.amount) === sale.cents;
  if (!matches(sale, saleOf(collection.metadata)) || !correctTotal(collection)) return LINK_CONFLICT;
  const sessions = collection.payment_sessions ?? [];
  const payments = collection.payments ?? [];
  const session = sessionIn(collection);
  const sameCollection = (row: any) => row.payment_collection_id === collection.id && row.provider_id === PROVIDER_ID && correctTotal(row);
  if (sessions.some((s: any) => !sameCollection(s)) || payments.length > 1) return LINK_CONFLICT;
  if (!session?.data?.id) return order || payments.length ? LINK_CONFLICT : null;
  const sameIntent = (data: any) => data?.id === session.data.id && data.session_id === session.id && data.store === sale.tenant &&
    data.connected_account_id === sale.account && data.stripe_mode === sale.stripe_mode && data.amount === sale.cents && data.currency === sale.currency;
  if (sessions.length !== 1 || !sameIntent(session.data)) return LINK_CONFLICT;
  const [payment] = payments;
  return payment && (!sameCollection(payment) || payment.payment_session_id !== session.id || !sameIntent(payment.data)) ? LINK_CONFLICT : null;
}

/** Every checkout and order that names this ticket, by variant, product or SKU, deleted order lines included. */
export async function readTicketSales(container: Container, event: AcceptedBooking, ticket: BookingTicketRecord): Promise<TicketSales> {
  const any = { $or: [{ variant_id: ticket.variantId }, { product_id: ticket.productId }, { variant_sku: ticket.sku }] };
  const orders = container.resolve(Modules.ORDER);
  const [cartLines, orderLines] = await Promise.all([
    container.resolve(Modules.CART).listLineItems(any, { select: ['id', 'cart_id'], take: null }),
    orders.listOrderLineItems(any, { select: ['id'], take: null, withDeleted: true }),
  ]);
  const cartIds = unique<string>(cartLines.map((l: any) => l.cart_id));
  const orderItems = orderLines.length ? await orders.listOrderItems({ item_id: orderLines.map((l: any) => l.id) }, { select: ['id', 'order_id', 'item_id'], take: null }) : [];
  const orderIds = unique<string>(orderItems.map((i: any) => i.order_id));
  const [carts, placed, reservations] = await Promise.all([
    cartIds.length ? query(container).graph({ entity: 'cart', fields: CART_FIELDS, filters: { id: cartIds } }) : { data: [] },
    orderIds.length ? query(container).graph({ entity: 'order', fields: ORDER_FIELDS, filters: { id: orderIds } }) : { data: [] },
    container.resolve(Modules.INVENTORY).listReservationItems({ inventory_item_id: ticket.itemId }, { select: ['id', 'line_item_id', 'quantity'], take: null }),
  ]);
  const links = await saleLinks(container, cartIds, orderIds, unique<string>(carts.data.map((c: any) => c.payment_collection?.id).filter(Boolean)));
  const sales: TicketSale[] = [];

  for (const order of placed.data) {
    const sale = saleOf(order.metadata);
    const cart = sale && carts.data.find((c: any) => c.id === sale.cart);
    const collection = cart?.payment_collection;
    const total = sale?.cents ?? linesTotal(order.items ?? []);
    const cancelled = Boolean(order.canceled_at) || order.status === 'canceled';
    const payment = paymentOf(collection, total, true);
    const stocked = (item: any) => reservations.filter((r: any) => r.line_item_id === item.id).reduce((sum: number, r: any) => sum + Number(r.quantity), 0) === Number(item.quantity);
    // Killed between the order and the rest of its completion (Medusa keeps such an order): finished by the next check
    const unfinished = !sale || links.linked(sale.cart) !== order.id || !order.payment_collections?.length || !cart?.completed_at || (!cancelled && !order.items.every(stocked));
    const wrong = mismatch(container, ticket, event, sale, order, null) ??
      (!sale || !cart || cart.email !== order.email || !matches(sale, saleOf(cart.metadata)) ||
       placed.data.some((other: any) => other.id !== order.id && saleOf(other.metadata)?.cart === cart.id)
        ? LINK_CONFLICT : mismatch(container, ticket, event, sale, cart, cart.id) ?? paymentProblem(sale, cart, links, order));
    const interrupted = !wrong && unfinished;
    const problem = wrong ?? (interrupted ? 'its order was interrupted before it was complete' : null);
    sales.push({
      cartId: sale?.cart ?? null, orderId: order.id, displayId: order.display_id ?? null, order: cancelled ? 'cancelled' : 'placed', seats: sale?.seats ?? linesSeats(order.items ?? []), cents: total,
      email: order.email ?? null, expiresAt: null, sessionId: sessionIn(collection)?.id ?? null, collectionId: collection?.id ?? null,
      paymentId: collection?.payments?.[0]?.id ?? null, payment: wrong ? 'unresolved' : payment, paidCents: wrong ? 0 : paidOf(collection), problem, interrupted,
      settled: cancelled && !problem && (payment === 'voided' || payment === 'refunded'), mails: Boolean(cart?.metadata?.[MAIL_MARK]),
    });
  }
  for (const cart of carts.data) {
    if (sales.some((s) => s.cartId === cart.id)) continue;
    const sale = saleOf(cart.metadata);
    const total = sale?.cents ?? linesTotal(cart.items ?? []);
    const payment = paymentOf(cart.payment_collection, total, false);
    const problem = mismatch(container, ticket, event, sale, cart, cart.id) ??
      (sale && paymentProblem(sale, cart, links)) ?? (links.linked(cart.id) || cart.completed_at ? 'its order is missing' : null);
    sales.push({
      cartId: cart.id, orderId: null, displayId: null, order: 'none', seats: sale?.seats ?? linesSeats(cart.items ?? []), cents: total, email: cart.email ?? null,
      expiresAt: sale?.expires_at ?? null, sessionId: sessionIn(cart.payment_collection)?.id ?? null, collectionId: cart.payment_collection?.id ?? null,
      // Paid for a booking that had ended, and paid back: kept as the record of that money
      paymentId: cart.payment_collection?.payments?.[0]?.id ?? null, payment: problem ? 'unresolved' : payment, paidCents: problem ? 0 : paidOf(cart.payment_collection), problem, interrupted: false, settled: !problem && (payment === 'voided' || payment === 'refunded'), mails: Boolean(cart.metadata?.[MAIL_MARK]),
    });
  }

  const live = sales.filter((s) => !s.settled);
  const count = (rows: TicketSale[]) => rows.reduce((sum, s) => sum + s.seats, 0);
  const sold = count(live.filter((s) => s.order !== 'none'));
  const held = count(live.filter((s) => s.order === 'none'));
  const agreed = ticketPrice(event.totalPrice, event.partySize)?.total ?? 0;
  const leftCents = agreed - live.reduce((sum, s) => sum + s.cents, 0);
  const left = ticket.quantity - sold - held;
  const reserved = count(live.filter((s) => s.order === 'placed'));
  const known = new Set(orderItems.map((i: any) => i.item_id));
  const problem =
    orderLines.some((l: any) => !known.has(l.id)) || placed.data.length !== orderIds.length || carts.data.length !== cartIds.length ? 'a sales record of this ticket is incomplete'
    : live.find((s) => s.problem)?.problem ?? null;
  return {
    sales, sold, held, left, leftCents,
    problem: problem ? `A ticket sale could not be verified: ${problem}.`
      : ticket.reserved !== reserved ? `${ticket.reserved} of its tickets are reserved in stock, but ${reserved} are in orders.`
      : left < 0 || leftCents < left * cents(ticket.unitPrice) || (left === 0 && leftCents !== 0) ? 'Its ticket sales do not add up to the agreed total.'
      : null,
  };
}

/**
 * The exact price of `seats`. Every seat costs the ticket price, and whoever takes the last seats also pays the cents
 * that did not divide: what is sold always adds up to the agreed total, once.
 */
export function quoteSeats({ left, leftCents }: Pick<TicketSales, 'left' | 'leftCents'>, unitCents: number, seats: number): { cents: number; lines: SaleLine[] } | null {
  if (!Number.isInteger(seats) || seats < 1 || seats > left) return null;
  const extra = seats === left ? leftCents - left * unitCents : 0;
  if (extra < 0) return null;
  const lines = extra ? [{ quantity: seats - 1, unitCents }, { quantity: 1, unitCents: unitCents + extra }] : [{ quantity: seats, unitCents }];
  return { cents: seats * unitCents + extra, lines: lines.filter((l) => l.quantity > 0) };
}

/** Any checkout or unsettled order anywhere in the store, or a booking still open for sale: an older build guards none of them. */
export async function ticketSalesOutstanding(container: Container): Promise<boolean> {
  const take = 200;
  for (let skip = 0; ; skip += take) {
    const { data } = await query(container).graph({ entity: 'product', fields: ['id', 'metadata'], filters: { handle: { $like: 'event-ticket-%' } }, pagination: { skip, take, order: { id: 'ASC' } } });
    // A cancelled booking sells nothing, whatever its ticket says
    const open = data.filter((p: any) => p.metadata?.chef_ticket_sales?.state === 'open').map((p: any) => p.metadata.chef_event_id);
    if (open.length && (await container.resolve(CHEF_EVENT_MODULE).listChefEvents({ id: open, status: 'confirmed' }, { select: ['id'], take: 1 })).length) return true;
    if (data.length < take) break;
  }
  const tickets = { variant_sku: { $like: 'EVENT-%' } };
  const lines = await container.resolve(Modules.CART).listLineItems(tickets, { select: ['id', 'cart_id'], take: null });
  const cartIds = unique<string>(lines.map((l: any) => l.cart_id));
  const over = (collection: any, total: number, ordered: boolean) => ['voided', 'refunded'].includes(paymentOf(collection, total, ordered));
  if (cartIds.length) {
    const { data } = await query(container).graph({ entity: 'cart', fields: CART_FIELDS, filters: { id: cartIds } });
    if (data.some((c: any) => !c.completed_at && !over(c.payment_collection, saleOf(c.metadata)?.cents ?? cents(c.total), false))) return true;
  }
  const orders = container.resolve(Modules.ORDER);
  const orderLines = await orders.listOrderLineItems(tickets, { select: ['id'], take: null });
  if (!orderLines.length) return false;
  const items = await orders.listOrderItems({ item_id: orderLines.map((l: any) => l.id) }, { select: ['id', 'order_id'], take: null });
  const { data } = await query(container).graph({ entity: 'order', fields: ORDER_FIELDS, filters: { id: unique(items.map((i: any) => i.order_id)) } });
  return data.some((o: any) => !(o.canceled_at || o.status === 'canceled') || !over(o.payment_collections?.[0], saleOf(o.metadata)?.cents ?? cents(o.total), true));
}
