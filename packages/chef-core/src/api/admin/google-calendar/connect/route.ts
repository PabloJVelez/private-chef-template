import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { z } from '@medusajs/framework/zod';
import { startGoogleSignIn } from '../../../../lib/google/connection';
import { generation, googleCommand } from '../../../../lib/google/http';

/** Starts (or repeats) sign-in: Google's page for the browser to open. */
export const POST = (req: AuthenticatedMedusaRequest, res: MedusaResponse) =>
  googleCommand(req, res, z.object({ expectedGeneration: generation }).strict(), async (body) => ({
    url: await startGoogleSignIn(req.scope, { adminId: req.auth_context.actor_id, ...body }),
  }));
