import { z } from "@medusajs/framework/zod"

/** From apps/medusa/src/admin/routes/chef-events/schemas.ts: its options, and its form schema for a new pending request. */
export const chefEventSchema = z.object({
  requestedDate: z.string().min(1, "Event date is required"),
  requestedTime: z.string().regex(/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/, "Time must be in HH:MM format"),
  partySize: z.number({ error: "Party size is required" }).int().min(2, "Party size must be at least 2").max(50, "Party size cannot exceed 50"),
  experience_type_id: z.string().min(1, "Select an experience"),
  templateProductId: z.string().min(1, "Select a menu"),
  locationType: z.enum(["customer_location", "chef_location"]),
  locationAddress: z.string().trim().min(1, "Location address is required"),
  firstName: z.string().trim().min(1, "First name is required"),
  lastName: z.string().trim().min(1, "Last name is required"),
  email: z.string().email("Invalid email address"),
  phone: z.string(),
  notes: z.string(),
  depositPaid: z.boolean(),
  acknowledgeGuest: z.boolean(),
  specialRequirements: z.string(),
})
export type ChefEventFormValues = z.infer<typeof chefEventSchema>

export const getDefaultChefEventValues = (): ChefEventFormValues => ({
  requestedDate: "",
  requestedTime: "",
  partySize: 4,
  experience_type_id: "",
  templateProductId: "",
  locationType: "customer_location",
  locationAddress: "",
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  notes: "",
  depositPaid: false,
  acknowledgeGuest: false,
  specialRequirements: "",
})

export const eventTypeOptions = [
  { value: 'cooking_class', label: 'Cooking Class' },
  { value: 'plated_dinner', label: 'Plated Dinner' },
  { value: 'buffet_style', label: 'Buffet Style' }
]

export const locationTypeOptions = [
  { value: 'customer_location', label: 'Customer Location' },
  { value: 'chef_location', label: 'Chef Location' }
]

export const statusOptions = [
  { value: 'pending', label: 'Pending' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'completed', label: 'Completed' }
]

export const STATUS_COLORS = { pending: 'orange', confirmed: 'green', cancelled: 'red', completed: 'grey' } as const
