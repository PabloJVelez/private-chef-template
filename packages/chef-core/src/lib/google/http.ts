import { z } from '@medusajs/framework/zod';
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { explainConflicts } from '../chef-event-http';
import { googleStatus } from './connection';

export const generation = z.string().min(1).max(100);
export const revision = z.string().min(1).max(100);

/** A command from Settings: checks its body, runs it, and answers with the new status. */
export async function googleCommand<T extends z.ZodTypeAny>(
  req: AuthenticatedMedusaRequest, res: MedusaResponse, schema: T, run: (body: z.infer<T>) => Promise<Record<string, unknown> | void>,
) {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ type: 'invalid_data', message: 'Reload the page and try again.' });
    return;
  }
  res.setHeader('cache-control', 'no-store');
  await explainConflicts(res, async () => {
    const answer = await run(parsed.data);
    res.json(answer ?? (await googleStatus(req.scope)));
  });
}
