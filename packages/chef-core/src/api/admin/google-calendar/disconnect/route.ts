import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { z } from '@medusajs/framework/zod';
import { disconnectGoogle } from '../../../../lib/google/connection';
import { generation, googleCommand, revision } from '../../../../lib/google/http';

/** Erases this store's credentials and turns checks off. Access at Google is the chef's to remove. */
export const POST = (req: AuthenticatedMedusaRequest, res: MedusaResponse) =>
  googleCommand(req, res, z.object({ expectedGeneration: generation, expectedRevision: revision.nullable() }).strict(),
    (body) => disconnectGoogle(req.scope, body));
