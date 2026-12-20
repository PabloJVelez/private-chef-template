/**
 * Admin chef events, from apps/medusa/src/api/admin/chef-events/route.ts. GET is unchanged. POST records one pending
 * request under the storefront's rules: the server takes the price and duration from the menu and the experience, and
 * refuses any other status, which the template's route accepted.
 */
import { parseQuery, requestQuery, eventFilters } from '../../../lib/chef-workspace/query'
import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CHEF_EVENT_MODULE } from "../../../modules/chef-event"
import type ChefEventModuleService from "../../../modules/chef-event/service"
import { z } from "@medusajs/framework/zod"
import { MedusaError } from "@medusajs/framework/utils"
import { SUBMISSION_KEY } from "../../../modules/chef-event/submission"
import { EXPERIENCE_TYPE_MODULE } from "../../../modules/experience-type"
import type ExperienceTypeModuleService from "../../../modules/experience-type/service"
import { createChefEventWorkflow } from "../../../workflows/create-chef-event"

const createChefEventSchema = z.object({
  status: z.literal("pending", { error: "Only a pending request can be created." }).default("pending"),
  slotStart: z.string().datetime().optional(),
  requestedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Requested date must be YYYY-MM-DD"),
  requestedTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be in HH:MM format"),
  partySize: z.number().int().min(2).max(50),
  // The rate the chef saw, in cents (0 means an explicit quote). Never the source of the price.
  expectedPricePerPerson: z.number().int().nonnegative(),
  experience_type_id: z.string().trim().min(1, "Select an experience before submitting."),
  templateProductId: z.string().trim().min(1, "Select a menu before submitting."),
  locationType: z.enum(["customer_location", "chef_location"]),
  locationAddress: z.string().trim().min(1),
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  email: z.string().email(),
  phone: z.string().default(""),
  notes: z.string().default(""),
  specialRequirements: z.string().default(""),
  depositPaid: z.boolean().default(false),
  /** Email the guest that the request was received. Only an explicit yes sends it. */
  acknowledgeGuest: z.boolean().default(false),
  /** One request per key: a double click or a retry after a lost response returns the first one's request */
  submission_key: z.string().regex(SUBMISSION_KEY, "Invalid submission key").optional(),
})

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

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const input = parseQuery(createChefEventSchema, req.body)
  const experience = await req.scope
    .resolve<ExperienceTypeModuleService>(EXPERIENCE_TYPE_MODULE)
    .retrieveExperienceType(input.experience_type_id)

  try {
    const { result } = await createChefEventWorkflow(req.scope).run({
      input: { ...input, eventType: experience.name, withoutNotifications: true },
    })

    res.status(result.replayed ? 200 : 201).json({ chefEvent: result.chefEvent })
  } catch (error) {
    // Medusa's generic 409 advises retrying with an Idempotency-Key. A changed price or a saved
    // request needs a different action. Preserve the workflow's explanation, as the store route does.
    if ((error as { type?: string } | null)?.type !== MedusaError.Types.CONFLICT) throw error
    res.status(409).json({ type: MedusaError.Types.CONFLICT, message: (error as Error).message })
  }
}
