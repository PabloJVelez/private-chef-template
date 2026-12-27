/**
 * Phase 5.2A: one digital ticket product per accepted booking. Off unless the app sets `projectConfig.chefTickets.enabled`.
 *
 * The product is a draft with one variant: stock = party size, no shipping, price = the total the chef accepted divided
 * by the party size. It is in no sales channel, and the Admin catalog routes cannot publish it or add it to a channel.
 * Selling it is a later phase.
 *
 * Why this is not Medusa's create-products workflow: a run of it that dies part-way is undone by crash recovery minutes
 * later, which could delete a ticket that a retry of the acceptance had found and linked. Here every record is one call
 * to Medusa's own module service, found again by an identity the database keeps unique (product handle, SKUs, price set
 * ID, link keys). Nothing is undone in the background: running it again continues from whatever exists.
 *
 * Ownership is the tenant, event and acceptance attempt in the product's (and inventory item's) metadata. A record with
 * the expected handle or SKU and any other owner is refused, never adopted.
 */
import type { ILockingModule } from '@medusajs/framework/types';
import { ContainerRegistrationKeys, MedusaError, Modules } from '@medusajs/framework/utils';

type Container = { resolve: (key: string) => any };

/** Set by the app. `publish` is for isolated tests only: no app setting turns it on. */
export type ChefTicketSettings = { storefront?: string; tenant: string; enabled: boolean; publish?: boolean; checkout?: TicketCheckoutSettings | null; /** Phase 5.2E (ticket-mail.ts): receipts and refund notices. */ receipts?: boolean };
/** Phase 5.2D (ticket-checkout.ts). Stripe requires matching server configuration. */
export type TicketCheckoutSettings = { mode: 'fixture' | 'stripe'; holdMinutes: number };
export const ticketSettings = (container: Container): ChefTicketSettings | null =>
  container.resolve('configModule').projectConfig.chefTickets ?? null;
export const ticketsEnabled = (container: Container) => ticketSettings(container)?.enabled === true;

export const TICKET_UNVERIFIED =
  "This booking's ticket could not be verified. Check the draft and reservation before trying Finish Acceptance again.";
const unverified = (): never => {
  throw new MedusaError(MedusaError.Types.CONFLICT, TICKET_UNVERIFIED);
};

type Booking = { id: string; partySize: number; totalPrice: unknown; productId?: string | null };
export type AcceptedBooking = Booking & { acceptanceExecution?: string | null };

/** The `EVENT-` prefix is how the template's payment code recognizes a ticket line. */
const names = (eventId: string) => ({
  handle: `event-ticket-${eventId.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  sku: `EVENT-${eventId}`,
  priceSet: `pset_ticket_${eventId}`,
});

/** Whole cents. An uneven split is rounded down, never up, and the difference is recorded for the payments phase. */
export function ticketPrice(totalPrice: unknown, partySize: number) {
  const total = Math.round(Number(totalPrice) * 100);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(partySize) || partySize < 1 || total < partySize) return null;
  const unit = Math.floor(total / partySize);
  return { total, unit, remainder: total - unit * partySize };
}

function ticketSpec(container: Container, event: Booking, attemptId: string) {
  const tenant = ticketSettings(container)?.tenant;
  const price = ticketPrice(event.totalPrice, event.partySize);
  if (!tenant || !price) return null;
  return {
    ...names(event.id),
    externalId: `ticket-${attemptId}`,
    unitPrice: price.unit / 100,
    metadata: {
      chef_tenant: tenant, chef_event_id: event.id, acceptance_attempt: attemptId,
      agreed_total_cents: price.total, party_size: event.partySize, unallocated_cents: price.remainder,
    },
  };
}
type TicketSpec = NonNullable<ReturnType<typeof ticketSpec>>;

const matches = (metadata: any, spec: TicketSpec) =>
  Object.entries(spec.metadata).every(([key, value]) => metadata?.[key] === value);

/** Validate the draft before adding any missing stock or links, as well as on final readback. */
function matchesProduct(product: any, spec: TicketSpec) {
  const [variant] = product?.variants ?? [];
  return product?.status === 'draft' && product.handle === spec.handle && product.external_id === spec.externalId &&
    matches(product.metadata, spec) && !product.sales_channels?.length && !product.shipping_profile &&
    product.variants?.length === 1 && variant?.sku === spec.sku && variant.manage_inventory === true &&
    variant.allow_backorder === false;
}

async function storeCurrency(container: Container) {
  const [store] = await container.resolve(Modules.STORE).listStores({}, { relations: ['supported_currencies'], take: 1 });
  return store?.supported_currencies?.find((c: any) => c.is_default)?.currency_code;
}

async function findProduct(container: Container, eventId: string) {
  const { data } = await container.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: 'product',
    fields: ['id', 'handle', 'external_id', 'status', 'metadata', 'variants.id', 'variants.sku',
      'variants.manage_inventory', 'variants.allow_backorder', 'sales_channels.id', 'shipping_profile.id'],
    filters: { handle: names(eventId).handle },
  });
  return data[0] ?? null;
}

/** Whether an earlier run of this acceptance started a ticket: it is then completed even if tickets were turned off since. */
export const ticketStarted = async (container: Container, eventId: string) => (await findProduct(container, eventId)) !== null;

/** Shared by every ticket of the store. One at a time: two bookings accepted together must not both create it. */
async function ticketLocation(container: Container): Promise<string> {
  const locking: ILockingModule = container.resolve(Modules.LOCKING);
  return locking.execute('chef-ticket-location', async () => {
    const locations = container.resolve(Modules.STOCK_LOCATION);
    const [found] = await locations.listStockLocations({ name: 'Digital Location' }, { take: 1 });
    return (found ?? (await locations.createStockLocations({ name: 'Digital Location' }))).id;
  });
}

async function readVariant(container: Container, variantId: string) {
  const { data } = await container.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: 'variant',
    fields: ['id', 'inventory_items.inventory_item_id', 'inventory_items.required_quantity', 'price_set.id'],
    filters: { id: variantId },
  });
  return data[0];
}

/** Creates or completes the draft ticket of an acceptance that already holds its time, and returns the product's ID. */
export async function ensureTicket(container: Container, event: Booking & { eventType: string }, attemptId: string): Promise<string> {
  const spec = ticketSpec(container, event, attemptId);
  if (!spec) return unverified();
  const { handle, sku, priceSet, metadata } = spec;
  const products = container.resolve(Modules.PRODUCT);
  const inventory = container.resolve(Modules.INVENTORY);
  const pricing = container.resolve(Modules.PRICING);
  const link = container.resolve(ContainerRegistrationKeys.LINK);

  // 1. The product, its option and its variant are one write. No guest name, address or notes in it.
  let product = await findProduct(container, event.id);
  if (!product) {
    await products.createProducts({
      title: `${event.eventType} ticket`,
      handle,
      external_id: spec.externalId,
      status: 'draft',
      metadata,
      options: [{ title: 'Ticket Type', values: ['Event Ticket'] }],
      variants: [{ title: 'Event Ticket', sku, manage_inventory: true, allow_backorder: false, options: { 'Ticket Type': 'Event Ticket' } }],
    });
    product = await findProduct(container, event.id);
  }
  if (!matchesProduct(product, spec)) return unverified();
  const [variant] = product.variants;

  // 2. Its stock: one ticket per guest, nothing to ship
  let [item] = await inventory.listInventoryItems({ sku }, { take: 1 });
  item ??= await inventory.createInventoryItems({ sku, title: 'Event Ticket', requires_shipping: false, metadata });
  if (item.requires_shipping !== false || !matches(item.metadata, spec)) return unverified();
  const levels = await inventory.listInventoryLevels({ inventory_item_id: item.id }, { take: 2 });
  if (!levels.length) {
    await inventory.createInventoryLevels([{ inventory_item_id: item.id, location_id: await ticketLocation(container), stocked_quantity: event.partySize }]);
  }

  // 3. Its price, in the store's own currency
  const currency = await storeCurrency(container);
  if (!currency) return unverified();
  const [set] = await pricing.listPriceSets({ id: [priceSet] }, { take: 1 });
  if (!set) await pricing.createPriceSets({ id: priceSet, prices: [{ amount: spec.unitPrice, currency_code: currency }] });

  // 4. Only the links that are missing: Medusa refuses a second price link, even an identical one
  const linked = await readVariant(container, variant.id);
  if (!linked?.inventory_items?.length)
    await link.create({ [Modules.PRODUCT]: { variant_id: variant.id }, [Modules.INVENTORY]: { inventory_item_id: item.id }, data: { required_quantity: 1 } });
  if (!linked?.price_set) await link.create({ [Modules.PRODUCT]: { variant_id: variant.id }, [Modules.PRICING]: { price_set_id: priceSet } });

  // 5. Read it all back before the booking may point at it
  if (!isReady(await readTicket(container, spec, product.id, item.id))) return unverified();
  return product.id;
}

/** One guest, one ticket, none reserved. */
const isReady = (ticket: BookingTicketRecord | null): ticket is BookingTicketRecord =>
  ticket !== null && ticket.stocked === ticket.quantity && ticket.reserved === 0;

/** The verified ticket with its stock as it is: full, or none once withdrawn (ticket-withdrawal.ts). */
export type BookingTicketRecord = {
  productId: string; variantId: string; sku: string; itemId: string; locationId: string; stocked: number; reserved: number;
  status: string; quantity: number; unitPrice: number; currency: string; unallocatedCents: number;
  /** The chef opened this booking's checkout (ticket-checkout.ts). The product is a draft either way. */
  salesOpen: boolean;
  salesMode?: 'test' | 'live';
  salesAccount?: string;
};

/** The same evidence is required to finish an acceptance, to show a ready ticket in Admin and to withdraw it. */
async function readTicket(container: Container, spec: TicketSpec, productId: string, expectedItemId?: string): Promise<BookingTicketRecord | null> {
  const product = await findProduct(container, spec.metadata.chef_event_id);
  if (product?.id !== productId || !matchesProduct(product, spec)) return null;
  const linked = await readVariant(container, product.variants[0].id);
  const items = linked?.inventory_items ?? [];
  if (items.length !== 1 || Number(items[0].required_quantity) !== 1 || linked?.price_set?.id !== spec.priceSet) return null;

  // Medusa populates price_set.prices with base prices only. Read the set's prices directly so a
  // price-list override cannot hide behind a matching base price. A second row is enough to refuse.
  const prices = await container.resolve(Modules.PRICING).listPrices({ price_set_id: [spec.priceSet] }, { take: 2 });
  if (prices.length !== 1) return null;
  const [price] = prices;
  const currency = await storeCurrency(container);
  if (!currency || price.currency_code !== currency || Number(price.amount) !== spec.unitPrice ||
    price.min_quantity != null || price.max_quantity != null || price.price_list_id || Number(price.rules_count ?? 0) !== 0) return null;
  const inventory = container.resolve(Modules.INVENTORY);
  const [item] = await inventory.listInventoryItems({ sku: spec.sku }, { take: 1 });
  if (!item || item.id !== items[0].inventory_item_id || (expectedItemId && item.id !== expectedItemId) ||
    item.requires_shipping !== false || !matches(item.metadata, spec)) return null;
  const levels = await inventory.listInventoryLevels({ inventory_item_id: item.id }, { take: 2 });
  if (levels.length !== 1) return null;
  const stocked = Number(levels[0].stocked_quantity);
  // Any other number was somebody's change
  if (stocked !== spec.metadata.party_size && stocked !== 0) return null;
  return {
    productId: product.id, variantId: product.variants[0].id, sku: spec.sku, itemId: item.id, locationId: levels[0].location_id,
    stocked, reserved: Number(levels[0].reserved_quantity),
    status: product.status as string,
    quantity: spec.metadata.party_size,
    unitPrice: spec.unitPrice,
    currency: currency as string,
    unallocatedCents: spec.metadata.unallocated_cents,
    salesOpen: product.metadata?.chef_ticket_sales?.state === 'open',
    salesMode: product.metadata?.chef_ticket_sales?.stripe_mode,
    salesAccount: product.metadata?.chef_ticket_sales?.account,
  };
}

export type TicketSummary = { state: 'ready'; status: string; quantity: number; unitPrice: number; currency: string; unallocatedCents: number } | { state: 'unverified' } | { state: 'withdrawn' };

/** A booking's own ticket, by its acceptance. Null: missing, altered or somebody else's. */
export async function readBookingTicket(container: Container, event: AcceptedBooking): Promise<BookingTicketRecord | null> {
  const spec = event.acceptanceExecution && ticketSpec(container, event, event.acceptanceExecution);
  return spec && event.productId ? readTicket(container, spec, event.productId) : null;
}

/** For Admin: the ticket of an accepted booking, or that it is not what the acceptance made. */
export async function ticketSummary(container: Container, event: AcceptedBooking & { status: string }, inOrders = 0): Promise<TicketSummary | undefined> {
  if (!event.productId) return undefined;
  const ticket = await readBookingTicket(container, event);
  if (event.status === 'cancelled' && ticket?.stocked === 0 && ticket.reserved === 0) return { state: 'withdrawn' };
  // Seats in verified orders are reserved stock. Any other reservation is somebody else's
  if (!ticket || !isReady({ ...ticket, reserved: ticket.reserved - inOrders })) return { state: 'unverified' };
  const { status, quantity, unitPrice, currency, unallocatedCents } = ticket;
  return { state: 'ready', status, quantity, unitPrice, currency, unallocatedCents };
}

/**
 * The last step, after the booking and its reservation are confirmed. Only runs where `publish` is set (isolated tests).
 * The caller holds the attempt's lock and has seen the booking confirmed.
 */
export async function publishTicket(container: Container, event: Booking & { status: string }, attemptId: string) {
  const settings = ticketSettings(container);
  if (!settings?.enabled || settings.publish !== true || event.status !== 'confirmed' || !event.productId) return;
  const product = await findProduct(container, event.id);
  const spec = ticketSpec(container, event, attemptId);
  if (!spec || product?.id !== event.productId || !matches(product.metadata, spec)) return unverified();
  if (product.status === 'published') return;
  if (!isReady(await readTicket(container, spec, product.id))) return unverified();
  await container.resolve(Modules.PRODUCT).updateProducts(product.id, { status: 'published' });
}
