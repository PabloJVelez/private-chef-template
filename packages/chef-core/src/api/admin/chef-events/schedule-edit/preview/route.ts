/** What moving a pending request would do. Saves and reserves nothing. */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { previewReschedule } from "../../../../../lib/event-reschedule"
import { signingSecret } from "../../../../../lib/event-reschedule-http"
import { previewBody } from "../../../../../lib/event-reschedule-reference"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const input = parseQuery(previewBody, req.body)
  res.json(await previewReschedule(req.scope, req.auth_context.actor_id, input, signingSecret(req)))
}
