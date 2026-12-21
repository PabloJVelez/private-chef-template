/**
 * One chef event in Admin, from apps/medusa/src/api/admin/chef-events/[id]/route.ts. GET leaves out the
 * ticket-availability lookup (pending requests have no ticket product) and adds the revision. POST changes the details
 * of a pending request: not its status, its time or, unless the chef sends one, its price. DELETE is not part of
 * chef-core: a rejected or cancelled request is kept.
 */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { updateEventBody } from "../../../../lib/chef-event-changes"
import { explainConflicts, revisedEvent } from "../../../../lib/chef-event-http"
import { parseQuery } from "../../../../lib/chef-workspace/query"
import { CHEF_EVENT_MODULE } from "../../../../modules/chef-event"
import type ChefEventModuleService from "../../../../modules/chef-event/service"
import { updateChefEventWorkflow } from "../../../../workflows/change-chef-event"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const found = await req.scope.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE).readRevisedEvent(req.params.id)
  res.json({ chefEvent: revisedEvent(found) })
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const { expectedRevision, ...changes } = parseQuery(updateEventBody, req.body)
  if (!Object.keys(changes).length) throw new MedusaError(MedusaError.Types.INVALID_DATA, "There is nothing to change.")
  await explainConflicts(res, async () => {
    const { result } = await updateChefEventWorkflow(req.scope).run({ input: { id: req.params.id, expectedRevision, changes } })
    res.json({ chefEvent: revisedEvent(result), replayed: result.replayed })
  })
}
