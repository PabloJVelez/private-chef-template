import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { z } from '@medusajs/framework/zod';
import { setGoogleChecks } from '../../../../lib/google/connection';
import { generation, googleCommand, revision } from '../../../../lib/google/http';

/** Turns calendar checks on or off. The only way to change them after the first schedule. */
export const POST = (req: AuthenticatedMedusaRequest, res: MedusaResponse) =>
  googleCommand(req, res, z.object({ enabled: z.boolean(), expectedGeneration: generation, expectedRevision: revision }).strict(),
    (body) => setGoogleChecks(req.scope, body));
