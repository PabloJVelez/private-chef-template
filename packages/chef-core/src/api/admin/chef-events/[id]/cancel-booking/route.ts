/**
 * Cancels a confirmed booking and frees its reserved time (lib/event-cancellation.ts). The template did this through
 * its general update (`status: 'cancelled'`); here it is its own command. It emails nobody, as in the template.
 */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { cancelBookingBody } from "../../../../../lib/chef-event-changes"
import { explainConflicts, revisedEvent } from "../../../../../lib/chef-event-http"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { cancelChefEventBookingWorkflow } from "../../../../../workflows/change-chef-event"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseQuery(cancelBookingBody, req.body)
  await explainConflicts(res, async () => {
    const { result } = await cancelChefEventBookingWorkflow(req.scope).run({ input: { eventId: req.params.id, ...body } })
    res.json({ chefEvent: { ...revisedEvent(result), releaseStatus: "released" }, replayed: result.replayed })
  })
}
