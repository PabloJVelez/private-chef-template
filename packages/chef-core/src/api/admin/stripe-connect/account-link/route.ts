import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { expressLink } from '../../../../lib/payments/connect';

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'private, no-store');
  try {
    res.json(await expressLink(req.scope));
  } catch {
    res.status(409).json({ message: 'Stripe setup could not be verified. Refresh or contact your operator.' });
  }
}
