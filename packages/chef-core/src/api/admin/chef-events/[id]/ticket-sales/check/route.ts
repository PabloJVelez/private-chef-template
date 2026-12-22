/** Check Payments: every checkout and order of this booking against Stripe. It never charges, captures or refunds. */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { explainConflicts } from "../../../../../../lib/chef-event-http"
import { checkTicketSales, ticketSalesSummary } from "../../../../../../lib/ticket-checkout"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await explainConflicts(res, async () => {
    const { unanswered } = await checkTicketSales(req.scope, req.params.id)
    res.json({ unanswered, ticketSales: await ticketSalesSummary(req.scope, req.params.id) })
  })
}
