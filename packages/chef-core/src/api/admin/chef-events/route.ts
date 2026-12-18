/**
 * Read-only Admin list of chef events for the two-chef pilot: the GET handler of
 * apps/medusa/src/api/admin/chef-events/route.ts, unchanged. The template's POST (create an event from Admin)
 * is not part of chef-core.
 */
import { parseQuery, requestQuery, eventFilters } from '../../../lib/chef-workspace/query'
import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CHEF_EVENT_MODULE } from "../../../modules/chef-event"
import type ChefEventModuleService from "../../../modules/chef-event/service"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const chefEventModuleService = req.scope.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE)

  const query = parseQuery(requestQuery, req.query)
  const { limit, offset } = query
  const filters = eventFilters(query)

  const [chefEvents, count] = await chefEventModuleService.listAndCountChefEvents(filters, {
    take: limit,
    skip: offset,
    order: { requestedDate: 'ASC', id: 'ASC' }
  })

  res.json({
    chefEvents,
    count,
    limit,
    offset
  })
}
