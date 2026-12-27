import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { startStandard } from '../../../../../lib/payments/connect';

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'private, no-store');
  try {
    res.json(await startStandard(req.scope, req.auth_context.actor_id));
  } catch {
    res.status(409).json({ message: 'Stripe setup could not be verified. Refresh or contact your operator.' });
  }
}
