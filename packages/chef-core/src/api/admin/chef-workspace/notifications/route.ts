import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { ticketsEnabled } from '../../../../lib/event-ticket';
import { chefEmailSettings } from '../../../../lib/request-emails';

/** What accepting or creating a request does in this store: whether it sends email, and whether it makes a draft ticket. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.json({ email_enabled: chefEmailSettings(req.scope) !== null, tickets_enabled: ticketsEnabled(req.scope) });
}
