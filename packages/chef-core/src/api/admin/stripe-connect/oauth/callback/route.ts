import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { finishStandard } from '../../../../../lib/payments/connect';

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('referrer-policy', 'no-referrer');
  let result = 'failed';
  try {
    if (!req.query.error) {
      await finishStandard(req.scope, req.auth_context.actor_id, req.query.state, req.query.code);
      result = 'connected';
    }
  } catch { /* Never echo or log the callback URL or provider response. */ }
  res.redirect(303, '/app/settings/stripe-connect?result=' + result);
}
