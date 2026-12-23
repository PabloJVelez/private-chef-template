/**
 * The last check before Medusa turns a cart into an order, and before a ticket gets into an ordinary cart, on every path:
 * these hooks run inside Medusa's own workflows, whichever route, subscriber or workflow started them.
 */
import { MedusaError } from '@medusajs/framework/utils';
import { addToCartWorkflow, completeCartWorkflow, createCartWorkflow } from '@medusajs/medusa/core-flows';
import { requireCompletable } from '../lib/ticket-checkout';
import { hasTicketVariant } from '../lib/ticket-catalog';
import { saleOf } from '../lib/ticket-sales';

const variants = (items: any[] | undefined) => (items ?? []).map((i) => i?.variant_id);
const refuse = () => new MedusaError(MedusaError.Types.NOT_ALLOWED, 'Booking tickets can only be bought through their own checkout.');

completeCartWorkflow.hooks.validate(async ({ cart }: any, { container }: any) => {
  if (saleOf(cart?.metadata) || (await hasTicketVariant(container, variants(cart?.items)))) await requireCompletable(container, cart.id);
});
createCartWorkflow.hooks.validate(async ({ input, cart }: any, { container }: any) => {
  if (saleOf(cart?.metadata ?? input?.metadata) || (await hasTicketVariant(container, variants(cart?.items ?? input?.items)))) throw refuse();
});
addToCartWorkflow.hooks.validate(async ({ input, cart }: any, { container }: any) => {
  if (saleOf(cart?.metadata) || (await hasTicketVariant(container, variants(input?.items)))) throw refuse();
});
