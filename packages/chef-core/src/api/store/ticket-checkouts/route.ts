/**
 * POST holds seats at the total the guest saw and starts the payment. The same `requestKey` is the same checkout, and
 * GET finds it by that key: a browser that lost the answer to its POST knows nothing else.
 */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { explainConflicts } from "../../../lib/chef-event-http"
import { parseQuery } from "../../../lib/chef-workspace/query"
import { requestedCheckout, startCheckout } from "../../../lib/ticket-checkout"

const body = z.strictObject({
  eventId: z.string().min(1).max(100),
  seats: z.number().int().min(1).max(50),
  expectedTotalCents: z.number().int().min(1).max(99_999_999),
  email: z.string().trim().toLowerCase().email().max(254),
  requestKey: z.string().uuid(),
})

const lookup = z.object({ eventId: z.string().min(1).max(100), requestKey: z.string().uuid() })

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const { eventId, requestKey } = parseQuery(lookup, req.query)
  res.setHeader("cache-control", "no-store")
  res.json({ checkout: await requestedCheckout(req.scope, eventId, requestKey) })
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const input = parseQuery(body, req.body)
  res.setHeader("cache-control", "no-store")
  await explainConflicts(res, async () => {
    res.json({ checkout: await startCheckout(req.scope, input) })
  })
}
