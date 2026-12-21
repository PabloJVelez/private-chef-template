import type { AuthenticatedMedusaRequest } from '@medusajs/framework/http';
import { parseQuery } from './chef-workspace/query';
import { referenceBody, verifyReference, type RescheduleCommand } from './event-reschedule-reference';

/** The Worker requires a JWT secret of 32 characters or more. */
export const signingSecret = (req: AuthenticatedMedusaRequest) =>
  (req.scope.resolve('configModule') as any).projectConfig.http.jwtSecret as string;

/** The command in a confirm or recover body, if this administrator previewed it. */
export const rescheduleCommand = (req: AuthenticatedMedusaRequest): RescheduleCommand =>
  verifyReference(parseQuery(referenceBody, req.body).reference, req.auth_context.actor_id, signingSecret(req));
