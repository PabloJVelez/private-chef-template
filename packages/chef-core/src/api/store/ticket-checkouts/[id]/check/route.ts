/** Asks Stripe what became of this checkout and finishes it. Safe to repeat. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { explainConflicts } from "../../../../../lib/chef-event-http"
import { checkCheckout } from "../../../../../lib/ticket-checkout"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("cache-control", "no-store")
  await explainConflicts(res, async () => {
    res.json({ checkout: await checkCheckout(req.scope, req.params.id) })
  })
}
