/** Refund what is left of one ticket order, then cancel it: only ever the chef's explicit choice (lib/ticket-checkout.ts). */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { explainConflicts } from "../../../../../../lib/chef-event-http"
import { parseQuery } from "../../../../../../lib/chef-workspace/query"
import { refundTicketOrder, ticketSalesSummary } from "../../../../../../lib/ticket-checkout"

const body = z.strictObject({ orderId: z.string().min(1).max(100), expectedRefundCents: z.number().int().min(0).max(99_999_999) })

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const input = parseQuery(body, req.body)
  await explainConflicts(res, async () => {
    const { refund } = await refundTicketOrder(req.scope, req.params.id, input, req.auth_context?.actor_id)
    res.json({ refund, ticketSales: await ticketSalesSummary(req.scope, req.params.id) })
  })
}
