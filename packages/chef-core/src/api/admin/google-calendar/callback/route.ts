import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { ContainerRegistrationKeys } from '@medusajs/framework/utils';
import { finishGoogleSignIn, type SignInResult } from '../../../../lib/google/connection';

/** Where Google sends the chef back, with their Admin session. Always answers with a clean URL and a result word. */
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  let result: SignInResult;
  try {
    const { state, code, error } = req.query;
    result = await finishGoogleSignIn(req.scope, { adminId: req.auth_context.actor_id, state, code, error });
  } catch {
    // Never the error itself: it could describe the request, whose URL carries the code.
    req.scope.resolve(ContainerRegistrationKeys.LOGGER).error('Google sign-in could not be finished.');
    result = 'failed';
  }
  res.setHeader('cache-control', 'no-store');
  res.setHeader('referrer-policy', 'no-referrer');
  res.redirect(303, `/app/settings/availability?google=${result}`);
}
