import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { connectStatus } from '../../../lib/payments/connect';

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'private, no-store');
  try {
    res.json(await connectStatus(req.scope));
  } catch {
    res.status(409).json({ message: 'Stripe setup could not be verified. Refresh or contact your operator.' });
  }
}
