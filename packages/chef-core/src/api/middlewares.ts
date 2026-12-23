import {
  defineMiddlewares,
  type MedusaNextFunction,
  type MedusaRequest,
  type MedusaResponse,
} from '@medusajs/framework/http';
import { guardPartialCapture, guardPaymentEvent, PAYMENT_WORKFLOWS } from '../lib/payments/guards';
import { guardTicketCart, guardTicketCollection, guardTicketOrder, guardTicketOrderBody, guardTicketOrderCancel, guardTicketPayment, guardTicketStock, TICKET_SALE_WORKFLOWS } from '../lib/ticket-sale-guards';
import { guardCartTickets, guardTicketImport, guardTicketProducts, guardTicketSalesChannel, TICKET_CATALOG_WORKFLOWS } from '../lib/ticket-catalog';

/** Workflows that write a chef event. Their only callers are the storefront's and Admin's chef-event routes. */
const EVENT_WRITING_WORKFLOWS = [
  'create-chef-event-workflow',
  'update-chef-event-workflow',
  'reject-chef-event-workflow',
  'cancel-chef-event-workflow',
  'edit-pending-event-schedule',
  'accept-chef-event-workflow',
  'resume-chef-event-acceptance-workflow',
  'cancel-chef-event-booking-workflow',
  'finish-chef-event-cancellation-workflow',
];

export default defineMiddlewares({
  routes: [
    // Both directions of Medusa's product <-> channel relationship. A ticket stays protected when the setting is off.
    { matcher: '/admin/products/batch', methods: ['POST'], middlewares: [guardTicketProducts] },
    { matcher: '/admin/products/:id', methods: ['POST', 'DELETE'], middlewares: [guardTicketProducts] },
    { matcher: '/admin/sales-channels/:id/products', methods: ['POST'], middlewares: [guardTicketSalesChannel] },
    { matcher: '/admin/products/import/:transaction_id/confirm', methods: ['POST'], middlewares: [guardTicketImport] },
    { matcher: '/admin/products/imports/:transaction_id/confirm', methods: ['POST'], middlewares: [guardTicketImport] },
    { matcher: '/store/carts', methods: ['POST'], middlewares: [guardCartTickets] },
    { matcher: '/store/carts/:id/line-items', methods: ['POST'], middlewares: [guardCartTickets] },
    // Admin's own ways to put a variant in an order
    ...['draft-orders', 'draft-orders/:id/edit/items', 'order-edits/:id/items', 'claims/:id/outbound/items', 'exchanges/:id/outbound/items'].map((path) => (
      { matcher: `/admin/${path}`, methods: ['POST' as const], middlewares: [guardCartTickets] }
    )),
    // A ticket checkout and its order change only through the checkout itself, a refund or a cancellation
    ...['/store/carts/:id', '/store/carts/:id/*'].map((matcher) => ({ matcher, methods: ['GET' as const, 'POST' as const, 'DELETE' as const], middlewares: [guardTicketCart] })),
    ...['/store/payment-collections', '/store/payment-collections/:id/*', '/admin/payment-collections/:id', '/admin/payment-collections/:id/*'].map((matcher) => (
      { matcher, methods: ['POST' as const, 'DELETE' as const], middlewares: [guardTicketCollection] }
    )),
    { matcher: '/admin/orders/:id', methods: ['POST'], middlewares: [guardTicketOrder] },
    { matcher: '/admin/orders/:id/*', methods: ['POST', 'DELETE'], middlewares: [guardTicketOrder] },
    { matcher: '/admin/orders/:id/cancel', methods: ['POST'], middlewares: [guardTicketOrderCancel] },
    ...['order-edits', 'returns', 'claims', 'exchanges'].map((path) => ({ matcher: `/admin/${path}`, methods: ['POST' as const], middlewares: [guardTicketOrderBody] })),
    ...['/admin/reservations', '/admin/reservations/:id'].map((matcher) => ({ matcher, methods: ['POST' as const, 'DELETE' as const], middlewares: [guardTicketStock] })),
    { matcher: '/hooks/payment/:provider', methods: ['POST'], middlewares: [guardPaymentEvent] },
    { matcher: '/admin/payments/:id/capture', methods: ['POST'], middlewares: [guardPartialCapture, guardTicketPayment] },
    { matcher: '/admin/payments/:id/refund', methods: ['POST'], middlewares: [guardTicketPayment] },
    {
      // Medusa's own Admin route can run any workflow by id: without this, Admin could write events past
      // the request route's checks. Compared with the decoded parameter.
      matcher: '/admin/workflows-executions/:workflow_id/*',
      methods: ['POST'],
      middlewares: [
        (req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) => {
          if (TICKET_CATALOG_WORKFLOWS.includes(req.params.workflow_id)) {
            res.status(403).json({ type: 'not_allowed', message: 'Use the Admin catalog routes to edit products and sales channels.' });
            return;
          }
          if (TICKET_SALE_WORKFLOWS.includes(req.params.workflow_id)) {
            res.status(403).json({ type: 'not_allowed', message: 'Use the cart, order and reservation routes.' });
            return;
          }
          if (PAYMENT_WORKFLOWS.includes(req.params.workflow_id)) {
            res.status(403).json({ type: 'not_allowed', message: 'Use the payment routes for payments.' });
            return;
          }
          if (!EVENT_WRITING_WORKFLOWS.includes(req.params.workflow_id)) return next();
          res.status(403).json({ type: 'not_allowed', message: 'Use the /admin/chef-events routes for event requests.' });
        },
      ],
    },
  ],
});
