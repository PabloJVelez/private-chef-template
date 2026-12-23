/** The seats left of one booking and their exact totals. 404 unless a chef opened its checkout. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ticketOffer } from "../../../../lib/ticket-checkout"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("cache-control", "no-store")
  res.json({ offer: await ticketOffer(req.scope, req.params.id) })
}
