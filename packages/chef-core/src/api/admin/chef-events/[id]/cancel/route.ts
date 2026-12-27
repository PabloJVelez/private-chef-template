/** Cancels a pending request. The record is kept and, as in the template, nobody is emailed. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { cancelEventBody } from "../../../../../lib/chef-event-changes"
import { explainConflicts, revisedEvent } from "../../../../../lib/chef-event-http"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { cancelChefEventWorkflow } from "../../../../../workflows/change-chef-event"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const { expectedRevision } = parseQuery(cancelEventBody, req.body)
  await explainConflicts(res, async () => {
    const { result } = await cancelChefEventWorkflow(req.scope).run({ input: { id: req.params.id, expectedRevision } })
    res.json({ chefEvent: revisedEvent(result), replayed: result.replayed })
  })
}
