import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { googleStatus } from '../../../../lib/google/connection';

/** Google Calendar status for Settings > Availability: local reads only, never the account, calendar or credentials. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'no-store');
  res.json(await googleStatus(req.scope));
}
