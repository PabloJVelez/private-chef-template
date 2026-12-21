/** Finishes a cancellation whose reserved time was not released yet: after a lost answer, a restart or another tab. */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { explainConflicts, revisedEvent } from "../../../../../../lib/chef-event-http"
import { finishChefEventCancellationWorkflow } from "../../../../../../workflows/change-chef-event"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await explainConflicts(res, async () => {
    const { result } = await finishChefEventCancellationWorkflow(req.scope).run({ input: { id: req.params.id } })
    res.json({ chefEvent: { ...revisedEvent(result), releaseStatus: "released" }, replayed: result.replayed })
  })
}
