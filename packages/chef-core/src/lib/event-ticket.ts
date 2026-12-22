/**
 * Phase 5.2A: one digital ticket product per accepted booking. Off unless the app sets `projectConfig.chefTickets.enabled`.
 *
 * The product is a draft with one variant: stock = party size, no shipping, price = the total the chef accepted divided
 * by the party size. It is in no sales channel, so the store API neither lists it nor lets a cart take it, even once
 * published. Selling it is a later phase.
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
export type ChefTicketSettings = { tenant: string; enabled: boolean; publish?: boolean };
export const ticketSettings = (container: Container): ChefTicketSettings | null =>
  container.resolve('configModule').projectConfig.chefTickets ?? null;
export const ticketsEnabled = (container: Container) => ticketSettings(container)?.enabled === true;

export const TICKET_UNVERIFIED =
  "This booking's ticket could not be verified, so the acceptance is not finished. Its time is still reserved. Try Finish Acceptance again.";
const unverified = (): never => {
  throw new MedusaError(MedusaError.Types.CONFLICT, TICKET_UNVERIFIED);
};

type Booking = { id: string; eventType: string; partySize: number; totalPrice: unknown; productId?: string | null };

/** The `EVENT-` prefix is how the template's payment code recognizes a ticket line. */
const names = (eventId: string) => ({
  handle: `event-ticket-${eventId.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  sku: `EVENT-${eventId}`,
  priceSet: `pset_ticket_${eventId}`,
});

/** Whole cents. An uneven split is rounded down, never up, and the difference is recorded for the payments phase. */
export function ticketPrice(totalPrice: unknown, partySize: number) {
  const total = Math.round(Number(totalPrice) * 100);
  const unit = Math.floor(total / partySize);
  return { total, unit, remainder: total - unit * partySize };
}

const owns = (metadata: any, tenant: string, eventId: string, attemptId: string) =>
  metadata?.chef_tenant === tenant && metadata?.chef_event_id === eventId && metadata?.acceptance_attempt === attemptId;

async function findProduct(container: Container, eventId: string) {
  const [product] = await container.resolve(Modules.PRODUCT).listProducts(
    { handle: names(eventId).handle }, { relations: ['variants'], take: 1 },
  );
  return product ?? null;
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
    fields: ['id', 'inventory_items.inventory_item_id', 'inventory_items.required_quantity', 'price_set.id', 'price_set.prices.amount', 'price_set.prices.currency_code'],
    filters: { id: variantId },
  });
  return data[0];
}

/** Creates or completes the draft ticket of an acceptance that already holds its time, and returns the product's ID. */
export async function ensureTicket(container: Container, event: Booking, attemptId: string): Promise<string> {
  const settings = ticketSettings(container);
  if (!settings?.tenant) return unverified();
  const { handle, sku, priceSet } = names(event.id);
  const { total, unit, remainder } = ticketPrice(event.totalPrice, event.partySize);
  const metadata = {
    chef_tenant: settings.tenant, chef_event_id: event.id, acceptance_attempt: attemptId,
    agreed_total_cents: total, party_size: event.partySize, unallocated_cents: remainder,
  };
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
      external_id: `ticket-${attemptId}`,
      status: 'draft',
      metadata,
      options: [{ title: 'Ticket Type', values: ['Event Ticket'] }],
      variants: [{ title: 'Event Ticket', sku, manage_inventory: true, allow_backorder: false, options: { 'Ticket Type': 'Event Ticket' } }],
    });
    product = await findProduct(container, event.id);
  }
  const [variant] = product?.variants ?? [];
  if (!product || !owns(product.metadata, settings.tenant, event.id, attemptId) || product.status !== 'draft' ||
    product.metadata.agreed_total_cents !== total || product.metadata.party_size !== event.partySize ||
    product.variants.length !== 1 || variant.sku !== sku) return unverified();

  // 2. Its stock: one ticket per guest, nothing to ship
  let [item] = await inventory.listInventoryItems({ sku }, { take: 1 });
  item ??= await inventory.createInventoryItems({ sku, title: 'Event Ticket', requires_shipping: false, metadata });
  if (!owns(item.metadata, settings.tenant, event.id, attemptId)) return unverified();
  const levels = await inventory.listInventoryLevels({ inventory_item_id: item.id }, { take: 2 });
  if (!levels.length) {
    await inventory.createInventoryLevels([{ inventory_item_id: item.id, location_id: await ticketLocation(container), stocked_quantity: event.partySize }]);
  }

  // 3. Its price, in the store's own currency
  const [store] = await container.resolve(Modules.STORE).listStores({}, { relations: ['supported_currencies'], take: 1 });
  const currency = store?.supported_currencies?.find((c: any) => c.is_default)?.currency_code;
  if (!currency) return unverified();
  const [set] = await pricing.listPriceSets({ id: [priceSet] }, { take: 1 });
  if (!set) await pricing.createPriceSets({ id: priceSet, prices: [{ amount: unit / 100, currency_code: currency }] });

  // 4. Only the links that are missing: Medusa refuses a second price link, even an identical one
  const linked = await readVariant(container, variant.id);
  if (!linked?.inventory_items?.length)
    await link.create({ [Modules.PRODUCT]: { variant_id: variant.id }, [Modules.INVENTORY]: { inventory_item_id: item.id }, data: { required_quantity: 1 } });
  if (!linked?.price_set) await link.create({ [Modules.PRODUCT]: { variant_id: variant.id }, [Modules.PRICING]: { price_set_id: priceSet } });

  // 5. Read it all back before the booking may point at it
  const ticket = await readTicket(container, product);
  const stored = await readVariant(container, variant.id);
  if (!ticket || stored.inventory_items[0].inventory_item_id !== item.id || stored.price_set.id !== priceSet || ticket.quantity !== event.partySize || Math.round(ticket.unitPrice * 100) !== unit || ticket.currency !== currency) return unverified();
  return product.id;
}

/** What is really stored for a ticket product, or null when any part is missing, doubled or needs shipping. */
async function readTicket(container: Container, product: any) {
  const [variant] = product.variants;
  const linked = await readVariant(container, variant.id);
  const items = linked?.inventory_items ?? [];
  const prices = linked?.price_set?.prices ?? [];
  if (items.length !== 1 || Number(items[0].required_quantity) !== 1 || prices.length !== 1) return null;
  const inventory = container.resolve(Modules.INVENTORY);
  const [item] = await inventory.listInventoryItems({ id: items[0].inventory_item_id }, { take: 1 });
  const levels = await inventory.listInventoryLevels({ inventory_item_id: items[0].inventory_item_id }, { take: 2 });
  if (!item || item.requires_shipping !== false || levels.length !== 1) return null;
  return {
    status: product.status as string,
    quantity: Number(levels[0].stocked_quantity),
    unitPrice: Number(prices[0].amount),
    currency: prices[0].currency_code as string,
    unallocatedCents: Number(product.metadata?.unallocated_cents ?? 0),
  };
}

export type TicketSummary = { state: 'ready'; status: string; quantity: number; unitPrice: number; currency: string; unallocatedCents: number } | { state: 'unverified' };

/** For Admin: the ticket of an accepted booking, or that it is not what the acceptance made. */
export async function ticketSummary(container: Container, event: { id: string; productId?: string | null; acceptanceExecution?: string | null }): Promise<TicketSummary | undefined> {
  if (!event.productId) return undefined;
  const product = await findProduct(container, event.id);
  const tenant = ticketSettings(container)?.tenant;
  if (!product || product.id !== event.productId || product.variants.length !== 1 || !tenant || !event.acceptanceExecution ||
    !owns(product.metadata, tenant, event.id, event.acceptanceExecution)) return { state: 'unverified' };
  const ticket = await readTicket(container, product);
  return ticket ? { state: 'ready', ...ticket } : { state: 'unverified' };
}

/**
 * The last step, after the booking and its reservation are confirmed. Only runs where `publish` is set (isolated tests).
 * The caller holds the attempt's lock and has seen the booking confirmed.
 */
export async function publishTicket(container: Container, event: { id: string; status: string; productId?: string | null }, attemptId: string) {
  const settings = ticketSettings(container);
  if (!settings?.enabled || settings.publish !== true || event.status !== 'confirmed' || !event.productId) return;
  const product = await findProduct(container, event.id);
  if (!product || product.id !== event.productId || !owns(product.metadata, settings.tenant, event.id, attemptId)) return unverified();
  if (product.status !== 'published') await container.resolve(Modules.PRODUCT).updateProducts(product.id, { status: 'published' });
}
