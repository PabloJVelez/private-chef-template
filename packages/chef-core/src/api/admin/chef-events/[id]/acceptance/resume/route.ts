/**
 * Finishes the acceptance a request is in the middle of: after a lost answer, a restart, or from another tab. It either
 * confirms the request or, when its time was taken meanwhile, returns it to pending. From
 * apps/medusa/src/api/admin/chef-events/[id]/acceptance/recover/route.ts.
 */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { acceptanceEmail, explainConflicts, revisedEvent } from "../../../../../../lib/chef-event-http"
import { resumeChefEventAcceptanceWorkflow } from "../../../../../../workflows/change-chef-event"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await explainConflicts(res, async () => {
    const { result } = await resumeChefEventAcceptanceWorkflow(req.scope).run({ input: { id: req.params.id } })
    res.json({ chefEvent: revisedEvent(result), replayed: result.replayed, guestEmail: acceptanceEmail(result.event) })
  })
}
