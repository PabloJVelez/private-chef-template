/** Rejects a pending request, from apps/medusa/src/api/admin/chef-events/[id]/reject/route.ts. The guest is emailed the reason. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { rejectEventBody } from "../../../../../lib/chef-event-changes"
import { explainConflicts, guestEmail, revisedEvent } from "../../../../../lib/chef-event-http"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { rejectChefEventWorkflow } from "../../../../../workflows/change-chef-event"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseQuery(rejectEventBody, req.body)
  await explainConflicts(res, async () => {
    const { result } = await rejectChefEventWorkflow(req.scope).run({ input: { id: req.params.id, ...body } })
    res.json({ chefEvent: revisedEvent(result), replayed: result.replayed, guestEmail: guestEmail(result.event) })
  })
}
