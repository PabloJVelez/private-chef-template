/**
 * One chef event in Admin, from apps/medusa/src/api/admin/chef-events/[id]/route.ts. GET adds the
 * revision and, for a booking with one, its ticket. POST changes the details
 * of a pending request: not its status, its time or, unless the chef sends one, its price. DELETE is not part of
 * chef-core: a rejected or cancelled request is kept.
 */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { updateEventBody } from "../../../../lib/chef-event-changes"
import { explainConflicts, revisedEvent } from "../../../../lib/chef-event-http"
import { parseQuery } from "../../../../lib/chef-workspace/query"
import { CHEF_EVENT_MODULE } from "../../../../modules/chef-event"
import type ChefEventModuleService from "../../../../modules/chef-event/service"
import { SCHEDULING_MODULE } from "../../../../modules/scheduling"
import type SchedulingModuleService from "../../../../modules/scheduling/service"
import { ticketSummary } from "../../../../lib/event-ticket"
import { ticketSalesSummary } from "../../../../lib/ticket-checkout"
import { bookingReleaseStatus } from "../../../../lib/event-cancellation"
import { updateChefEventWorkflow } from "../../../../workflows/change-chef-event"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const found = await req.scope.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE).readRevisedEvent(req.params.id)
  // The event and email intent can commit just before the final hold transition is interrupted.
  const { event } = found
  const reservationPending = event.status === "confirmed" && !!event.acceptanceExecution &&
    (await req.scope.resolve<SchedulingModuleService>(SCHEDULING_MODULE).listReservations(
      { id: event.acceptanceExecution, owner_id: event.id, attempt_id: event.acceptanceExecution, state: "held" },
      { select: ["id"], take: 1 },
    )).length > 0
  // Keep ordinary reads identical to the event returned by an edit or replay.
  const chefEvent = revisedEvent(found)
  const release = await bookingReleaseStatus(req.scope, event)
  // The booking must stay readable when its sales are not. Cancelling and selling refuse on their own
  let unreadable = false
  const sales = await ticketSalesSummary(req.scope, event.id).catch((error: Error) => {
    req.scope.resolve(ContainerRegistrationKeys.LOGGER).warn(`[tickets] sales records unreadable: ${error?.message}`)
    unreadable = true
    return undefined
  })
  const ticket = await ticketSummary(req.scope, event, sales?.inOrders)
  res.json({
    chefEvent: {
      ...chefEvent,
      ...(ticket ? { ticket } : {}),
      ...(sales ? { ticketSales: sales } : {}),
      ...(unreadable ? { ticketSalesUnreadable: true } : {}),
      ...(reservationPending ? { reservationPending: true } : {}),
      ...release,
      ...(release?.releaseStatus === "pending" ? { releasePending: true } : {}),
    },
  })
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const { expectedRevision, ...changes } = parseQuery(updateEventBody, req.body)
  if (!Object.keys(changes).length) throw new MedusaError(MedusaError.Types.INVALID_DATA, "There is nothing to change.")
  await explainConflicts(res, async () => {
    const { result } = await updateChefEventWorkflow(req.scope).run({ input: { id: req.params.id, expectedRevision, changes } })
    res.json({ chefEvent: revisedEvent(result), replayed: result.replayed })
  })
}
