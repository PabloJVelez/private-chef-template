/**
 * The ordinary routes in front of a ticket checkout and its order (Phase 5.2D). A cart of tickets belongs to its own
 * checkout: another item, address, code or payment would change what was agreed. A ticket order can be refunded, captured
 * and, once its money is back, cancelled; anything that ships, edits, returns or marks it paid is refused.
 */
import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { ContainerRegistrationKeys, MedusaError, Modules } from '@medusajs/framework/utils';
import { requireCancellableOrder, requireTicketPayment } from './ticket-checkout';
import { hasTicketVariant } from './ticket-catalog';
import { saleOf } from './ticket-sales';

type Container = { resolve: (key: string) => any };

/** They change carts, orders or stock holds by ID, past the routes guarded here. */
export const TICKET_SALE_WORKFLOWS = [
  'complete-cart', 'create-cart', 'add-to-cart', 'update-cart', 'update-line-item-in-cart', 'update-cart-promotions', 'create-cart-credit-lines', 'delete-cart-credit-lines',
  'add-shipping-method-to-cart', 'transfer-cart-customer', 'refresh-cart-items', 'create-payment-collection-for-cart', 'refresh-payment-collection-for-cart', 'delete-payment-sessions',
  'cancel-payment-collection', 'authorize-payment-session-for-order', 'refund-captured-payments-workflow', 'refund-payment-and-recreate-payment-session', 'mark-payment-collection-as-paid',
  'cancel-order', 'complete-order-workflow', 'update-order-workflow', 'create-orders', 'order-add-line-items', 'order-edit-add-new-item', 'add-draft-order-items', 'create-order-credit-lines',
  'create-order-fulfillment', 'create-order-payment-collection', 'create-or-update-order-payment-collection', 'begin-order-edit-order', 'begin-return-order', 'begin-claim-order', 'begin-exchange-order',
  'create-complete-return-order', 'create-reservations-workflow', 'update-reservations-workflow', 'delete-reservations', 'delete-reservations-by-line-items',
];

const refuse = (res: MedusaResponse, message: string) => void res.status(403).json({ type: 'not_allowed', message });
const CHECKOUT_ONLY = 'Booking tickets can only be bought through their own checkout.';
const ORDER_ONLY = 'A ticket order cannot be changed, fulfilled, returned or marked as paid. Refund it, then cancel it.';

async function isTicketCart(container: Container, id: unknown) {
  if (typeof id !== 'string') return false;
  const [cart] = await container.resolve(Modules.CART).listCarts({ id }, { relations: ['items'], take: 1, withDeleted: true });
  return Boolean(cart) && (saleOf(cart.metadata) !== null || hasTicketVariant(container, (cart.items ?? []).map((i: any) => i.variant_id)));
}

async function ticketOrder(container: Container, id: unknown) {
  if (typeof id !== 'string') return null;
  const [order] = await container.resolve(Modules.ORDER).listOrders({ id }, { relations: ['items'], take: 1 });
  return order && (saleOf(order.metadata) || (await hasTicketVariant(container, (order.items ?? []).map((i: any) => i.variant_id)))) ? order : null;
}

export async function guardTicketCart(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  if (await isTicketCart(req.scope, req.params.id)) return refuse(res, CHECKOUT_ONLY);
  next();
}

export async function guardTicketCollection(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const { cart_id, order_id } = (req.body ?? {}) as { cart_id?: unknown; order_id?: unknown };
  let refused = (await isTicketCart(req.scope, cart_id)) || Boolean(await ticketOrder(req.scope, order_id));
  if (!refused && req.params.id) {
    const { data } = await req.scope.resolve(ContainerRegistrationKeys.QUERY).graph({ entity: 'payment_collection', fields: ['id', 'metadata', 'cart.id', 'order.id'], filters: { id: req.params.id } });
    const [found] = data as any[];
    refused = Boolean(found) && (saleOf(found.metadata) !== null || (await isTicketCart(req.scope, found.cart?.id)) || Boolean(await ticketOrder(req.scope, found.order?.id)));
  }
  if (refused) return refuse(res, CHECKOUT_ONLY);
  next();
}

export async function guardTicketOrder(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  // Cancelling has its own check below
  if (!/\/cancel\/?$/i.test(req.path) || /\/fulfillments\//i.test(req.path)) if (await ticketOrder(req.scope, req.params.id)) return refuse(res, ORDER_ONLY);
  next();
}

export async function guardTicketOrderBody(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  if (await ticketOrder(req.scope, (req.body as { order_id?: unknown } | undefined)?.order_id)) return refuse(res, ORDER_ONLY);
  next();
}

export async function guardTicketPayment(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const [payment] = await req.scope.resolve(Modules.PAYMENT).listPayments({ id: req.params.id }, { take: 1 });
  if (!payment?.payment_collection_id) return next();
  const { data } = await req.scope.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: 'payment_collection', fields: ['id', 'metadata', 'cart.metadata', 'order.metadata'], filters: { id: payment.payment_collection_id },
  });
  const [collection] = data as any[];
  const binding = saleOf(collection?.metadata) ?? saleOf(collection?.cart?.metadata) ?? saleOf(collection?.order?.metadata);
  if (!binding) return next();
  try {
    await requireTicketPayment(req.scope, binding, payment.id);
  } catch {
    res.status(409).json({ type: 'conflict', message: 'This ticket payment could not be verified. Use Check Payments on the booking first.' });
    return;
  }
  next();
}

export async function guardTicketOrderCancel(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const order = await ticketOrder(req.scope, req.params.id);
  if (!order) return next();
  try {
    await requireCancellableOrder(req.scope, order.id, order.metadata);
  } catch (error) {
    if (!(error instanceof MedusaError)) throw error;
    res.status(409).json({ type: error.type, message: error.message });
    return;
  }
  next();
}

export async function guardTicketStock(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const inventory = req.scope.resolve(Modules.INVENTORY);
  const ids = [(req.body as { inventory_item_id?: unknown } | undefined)?.inventory_item_id];
  if (req.params.id) ids.push((await inventory.listReservationItems({ id: req.params.id }, { take: 1 }))[0]?.inventory_item_id);
  const id = ids.filter((v): v is string => typeof v === 'string');
  if (id.length && (await inventory.listInventoryItems({ id }, { take: id.length })).some((i: any) => i.sku?.startsWith('EVENT-') && i.metadata?.chef_event_id))
    return refuse(res, 'The stock of a booking ticket is reserved only by its orders.');
  next();
}
