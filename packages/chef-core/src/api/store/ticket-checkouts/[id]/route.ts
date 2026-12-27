/** A checkout as last recorded here. Its ID is the guest's key to it; no payment secret or internal ID is returned. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { checkoutView } from "../../../../lib/ticket-checkout"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("cache-control", "no-store")
  res.json({ checkout: await checkoutView(req.scope, req.params.id) })
}
