/** Saves a reviewed preview, once however often it is sent. */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { explainConflicts, revisedEvent } from "../../../../../lib/chef-event-http"
import { rescheduleCommand } from "../../../../../lib/event-reschedule-http"
import { editPendingEventScheduleWorkflow } from "../../../../../workflows/change-chef-event"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const input = rescheduleCommand(req)
  await explainConflicts(res, async () => {
    const { result } = await editPendingEventScheduleWorkflow(req.scope).run({ input })
    res.json({ chefEvent: revisedEvent(result), replayed: result.replayed })
  })
}
