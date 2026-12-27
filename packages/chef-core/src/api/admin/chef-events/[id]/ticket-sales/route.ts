/** Opens or stops one booking's isolated ticket checkout (lib/ticket-checkout.ts). */
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { explainConflicts } from "../../../../../lib/chef-event-http"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { setTicketSales, ticketSalesSummary } from "../../../../../lib/ticket-checkout"

const body = z.strictObject({ open: z.boolean(), stripeMode: z.enum(["test", "live"]).optional() })

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { open, stripeMode } = parseQuery(body, req.body)
  await explainConflicts(res, async () => {
    await setTicketSales(req.scope, req.params.id, open, stripeMode)
    res.json({ ticketSales: await ticketSalesSummary(req.scope, req.params.id) })
  })
}
