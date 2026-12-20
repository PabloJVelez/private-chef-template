import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { chefEmailSettings } from '../../../../lib/request-emails';

/** Whether this store sends email, so the Admin offers the guest's acknowledgment only when it can be sent. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.json({ email_enabled: chefEmailSettings(req.scope) !== null });
}
