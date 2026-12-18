/**
 * Read-only Admin detail of one chef event for the two-chef pilot: the GET handler of
 * apps/medusa/src/api/admin/chef-events/[id]/route.ts without the ticket-availability lookup (pending requests
 * have no ticket product). The template's POST (update) and DELETE are not part of chef-core.
 */
import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CHEF_EVENT_MODULE } from "../../../../modules/chef-event"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const chefEventModuleService = req.scope.resolve(CHEF_EVENT_MODULE) as any
  const { id } = req.params

  const chefEvent = await chefEventModuleService.retrieveChefEvent(id)

  if (!chefEvent) {
    return res.status(404).json({ message: "Chef event not found" })
  }

  res.json({ chefEvent })
}
