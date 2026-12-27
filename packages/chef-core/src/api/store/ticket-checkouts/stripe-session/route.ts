import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { z } from '@medusajs/framework/zod';
import { explainConflicts } from '../../../../lib/chef-event-http';
import { parseQuery } from '../../../../lib/chef-workspace/query';
import { stripeForHold } from '../../../../lib/ticket-checkout';

const lookup = z.strictObject({ eventId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), requestKey: z.string().uuid() });

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('cache-control', 'private, no-store');
  const { eventId, requestKey } = parseQuery(lookup, req.body);
  await explainConflicts(res, async () => {
    res.json({ stripe: await stripeForHold(req.scope, eventId, requestKey) });
  });
}
