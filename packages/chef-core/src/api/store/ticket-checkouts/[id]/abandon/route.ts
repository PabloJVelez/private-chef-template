/** The guest gives the seats back. Refused by Stripe's own record once anything was paid. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { explainConflicts } from "../../../../../lib/chef-event-http"
import { checkCheckout } from "../../../../../lib/ticket-checkout"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("cache-control", "no-store")
  await explainConflicts(res, async () => {
    res.json({ checkout: await checkCheckout(req.scope, req.params.id, true) })
  })
}
