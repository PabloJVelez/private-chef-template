import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { createChefEventWorkflow, MENU_OPTION_UNAVAILABLE, PARTY_SIZE_UNAVAILABLE } from "../../../workflows/create-chef-event"
import { EXPERIENCE_TYPE_MODULE } from "../../../modules/experience-type"
import type ExperienceTypeModuleService from "../../../modules/experience-type/service"
import { chefEventReceipt, REQUEST_UPDATED_SINCE, SUBMISSION_KEY } from "../../../modules/chef-event/submission"
import { MedusaError } from "@medusajs/framework/utils"
import { ACCEPTANCE_POLICY_MESSAGES, TIME_UNAVAILABLE } from "../../../lib/acceptance-messages"

const attributionTouchSchema = z.object({
  utm_source: z.string().optional(),
  utm_medium: z.string().optional(),
  utm_campaign: z.string().optional(),
  utm_content: z.string().optional(),
  utm_term: z.string().optional(),
  gclid: z.string().optional(),
  fbclid: z.string().optional(),
  landing_page: z.string(),
  referrer: z.string().optional(),
  seen_at: z.string(),
}).passthrough()

const attributionSchema = z.object({
  first_touch: attributionTouchSchema.optional(),
  last_touch: attributionTouchSchema.optional(),
}).passthrough()

const createStoreChefEventSchema = z.object({
  slotStart: z.string().datetime(),
  requestedDate: z.string().min(1, "Requested date is required"),
  requestedTime: z.string().regex(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, "Invalid time format"),
  partySize: z.number().int().min(2, "Minimum party size is 2").max(50, "Maximum party size is 50"),
  eventType: z.string().min(1, "Event type is required"),
  experience_type_id: z.string().optional(),
  templateProductId: z.string().optional(),
  locationType: z.enum(['customer_location', 'chef_location']),
  locationAddress: z.string().min(3, "Address must be at least 3 characters"),
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  email: z.string().email("Valid email is required"),
  phone: z.string().min(1, "Phone is required"),
  notes: z.string().optional(),
  specialRequirements: z.string().optional(),
  attribution: attributionSchema.optional(),
  /** One request per key: copies of a submission (double click, retry) return the first one's request */
  submission_key: z.string().regex(SUBMISSION_KEY, "Invalid submission key").optional(),
})

export async function POST(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const logger = req.scope.resolve<import("@medusajs/framework/types").Logger>("logger")

  try {
    const validatedData = createStoreChefEventSchema.parse(req.body)

    let eventType = validatedData.eventType.trim()
    let experienceTypeId: string | null = validatedData.experience_type_id?.trim() || null

    if (experienceTypeId) {
      try {
        const experienceTypeSvc = req.scope.resolve(EXPERIENCE_TYPE_MODULE) as ExperienceTypeModuleService
        const experienceType = await experienceTypeSvc.retrieveExperienceType(experienceTypeId)
        eventType = experienceType.name
      } catch {
        logger.warn(`Experience type ${experienceTypeId} not found, using provided eventType`)
        experienceTypeId = null
      }
    }

    const { result } = await createChefEventWorkflow(req.scope).run({
      input: {
        ...validatedData,
        eventType,
        experience_type_id: experienceTypeId,
        status: 'pending',
        templateProductId: validatedData.templateProductId?.trim() || undefined,
        depositPaid: false,
      }
    })

    // the same answer for every copy of a submission: 201 when this copy created the request, 200 when an
    // earlier copy did
    res.status(result.replayed ? 200 : 201).json({
      chefEvent: chefEventReceipt(result.chefEvent),
      message: "Event request submitted successfully. You will receive a response within 24-48 hours."
    })

  } catch (error) {
    logger.error(`Error creating store chef event request: ${error instanceof Error ? error.message : String(error)}`)

    // a step's error reaches here as the workflow engine rethrows it (possibly serialized): matched by its type
    if ((error as { type?: string } | null)?.type === MedusaError.Types.CONFLICT) {
      const { code } = error as { code?: string }
      res.status(409).json({ type: MedusaError.Types.CONFLICT, ...(code === REQUEST_UPDATED_SINCE ? { code } : {}), message: (error as Error).message })
      return
    }

    const code = (error as { code?: string } | null)?.code
    if (code === MENU_OPTION_UNAVAILABLE || code === PARTY_SIZE_UNAVAILABLE) {
      res.status(400).json({ type: MedusaError.Types.INVALID_DATA, code, message: (error as Error).message })
      return
    }

    // The chosen time stopped being offered after the guest saw it: since acceptance, usually because the chef accepted
    // another request over it. The guest picks another time; this is not a server fault.
    // Only that: a failed lookup can also end in a policy message, and must stay a server error.
    if ((error as Error | null)?.message === ACCEPTANCE_POLICY_MESSAGES.unavailable) {
      res.status(400).json({ type: MedusaError.Types.NOT_ALLOWED, code: TIME_UNAVAILABLE, message: (error as Error).message })
      return
    }

    if (error instanceof z.ZodError) {
      res.status(400).json({
        message: "Validation error",
        errors: error.issues
      })
      return
    }

    res.status(500).json({
      message: "Internal server error",
      error: error instanceof Error ? error.message : "Unknown error"
    })
  }
}
