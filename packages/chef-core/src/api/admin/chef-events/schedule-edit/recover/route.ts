/** After a lost answer: whether the confirmation was saved. Changes nothing. */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { explainConflicts, revisedEvent } from "../../../../../lib/chef-event-http"
import { rescheduleCommand } from "../../../../../lib/event-reschedule-http"
import { recoverReschedule } from "../../../../../lib/event-reschedule"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const input = rescheduleCommand(req)
  await explainConflicts(res, async () => {
    const found = await recoverReschedule(req.scope, input)
    res.json({ chefEvent: revisedEvent(found), saved: found.saved })
  })
}
