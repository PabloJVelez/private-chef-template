/**
 * Tickets are sold only by their own checkout (ticket-checkout.ts). Protect the product at the ordinary Medusa entry
 * points, not just in the booking UI. Do not use the setting here: a previous deployment may already have created drafts.
 */
import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { Modules } from '@medusajs/framework/utils';

// These can otherwise bypass the validated Admin routes through workflows-executions/:workflow_id/run.
export const TICKET_CATALOG_WORKFLOWS = [
  'update-products', 'batch-products', 'link-products-to-sales-channel', 'import-products', 'import-products-as-chunks',
  'create-link', 'update-link', 'batch-links', 'delete-products',
];

export const isTicket = (p: any) => p?.external_id?.startsWith('ticket-accept_') ||
  p?.handle?.startsWith('event-ticket-') || Boolean(p?.metadata?.chef_event_id && p?.metadata?.acceptance_attempt);

async function containsTicket(req: MedusaRequest, ids: unknown[]) {
  const id = ids.filter((v): v is string => typeof v === 'string');
  if (!id.length) return false;
  const products = await req.scope.resolve(Modules.PRODUCT).listProducts({ id }, { take: id.length });
  return products.some(isTicket);
}

export async function hasTicketVariant(container: { resolve: (key: string) => any }, ids: unknown[]) {
  const id = [...new Set(ids.filter((v): v is string => typeof v === 'string'))];
  if (!id.length) return false;
  const variants = await container.resolve(Modules.PRODUCT).listProductVariants({ id }, { relations: ['product'], take: id.length });
  return variants.some((v: any) => isTicket(v.product));
}

function refuse(res: MedusaResponse) {
  res.status(403).json({ type: 'not_allowed', message: 'Booking tickets cannot be published, deleted, assigned to sales channels or sold.' });
}

export async function guardTicketProducts(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  // Batch and single edits must both protect the identity fields as well as status.
  // Deleting one would leave a booking that can never prove its ticket withdrawn.
  const body = req.body as { update?: { id: string }[]; delete?: string[] } | undefined;
  const ids = [req.params.id, ...(Array.isArray(body?.update) ? body.update.map((p) => p?.id) : []), ...(Array.isArray(body?.delete) ? body.delete : [])];
  if (await containsTicket(req, ids)) return refuse(res);
  next();
}

export async function guardTicketSalesChannel(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const add = (req.body as { add?: string[] })?.add;
  if (Array.isArray(add) && await containsTicket(req, add)) return refuse(res);
  next();
}

export async function guardTicketImport(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  // CSV confirmation supplies only a transaction id, not the products being overwritten.
  const [ticket] = await req.scope.resolve(Modules.PRODUCT).listProducts({ handle: { $like: 'event-ticket-%' } }, { take: 1 });
  if (ticket) {
    res.status(403).json({ type: 'not_allowed', message: 'Use Products or batch edits instead of CSV imports in a store with booking tickets.' });
    return;
  }
  next();
}

export async function guardCartTickets(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  // Also reject already linked tickets, including a draft left by an earlier build.
  const body = req.body as { variant_id?: string; items?: { variant_id?: string }[] };
  const items = Array.isArray(body?.items) ? body.items : [body];
  if (await hasTicketVariant(req.scope, items.map((item) => item?.variant_id))) return refuse(res);
  next();
}
