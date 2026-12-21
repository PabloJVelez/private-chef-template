/** Accepts a pending request and protects its time (lib/event-acceptance.ts). From apps/medusa/src/api/admin/chef-events/[id]/accept/route.ts, without the ticket product. */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { acceptEventBody } from "../../../../../lib/chef-event-changes"
import { acceptanceEmail, explainConflicts, revisedEvent } from "../../../../../lib/chef-event-http"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { acceptChefEventWorkflow } from "../../../../../workflows/change-chef-event"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseQuery(acceptEventBody, req.body)
  await explainConflicts(res, async () => {
    const { result } = await acceptChefEventWorkflow(req.scope).run({
      input: { eventId: req.params.id, actorId: req.auth_context.actor_id, ...body },
    })
    res.json({ chefEvent: revisedEvent(result), replayed: result.replayed, guestEmail: acceptanceEmail(result.event) })
  })
}
