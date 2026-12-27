import { model } from "@medusajs/framework/utils"

export type ChefEventAdditionalChargeStatus = "pending" | "paid" | "void"

export type ChefEventAdditionalCharge = {
  id: string
  name: string
  /**
   * Amount in cents.
   */
  amount: number
  status: ChefEventAdditionalChargeStatus
  paid_at?: string | null
  paid_order_id?: string | null
  notes?: string | null
  sort_order?: number | null
  created_at: string
  updated_at: string
}

export const ChefEvent = model.define("chef_event", {
  // Basic fields
  id: model.id().primaryKey(),
  status: model.enum([
    'pending',
    'confirmed', 
    'cancelled',
    'completed'
  ]).default('pending'),
  
  // Event details
  requestedDate: model.dateTime(),
  requestedTime: model.text(), // Format: HH:mm
  partySize: model.number(),
  /** Display name from experience catalog or legacy enum string (cooking_class, etc.) */
  eventType: model.text(),
  experience_type_id: model.text().nullable(),
  templateProductId: model.text(),
  /** Event-owned editable menu created from templateProductId. */
  eventMenuId: model.text().nullable(),
  
  // Location details
  locationType: model.enum([
    'customer_location',
    'chef_location'
  ]),
  locationAddress: model.text(),
  
  // Contact information
  firstName: model.text(),
  lastName: model.text(),
  email: model.text(),
  phone: model.text(),
  notes: model.text(),
  attribution: model.json().nullable(),
  
  // Additional event-specific fields
  totalPrice: model.bigNumber(),
  depositPaid: model.boolean().default(false),
  specialRequirements: model.text(),
  estimatedDuration: model.number().nullable(), // Duration in minutes
  timeZone: model.text().default("America/Chicago"),
  
  occupiedStart: model.dateTime().nullable(),
  occupiedEnd: model.dateTime().nullable(),
  availabilitySnapshot: model.json().nullable(),
  acceptanceToken: model.text().nullable(),
  acceptanceExecution: model.text().nullable(),

  // Acceptance/Rejection tracking fields
  productId: model.text().nullable(), // Link to created product for ticket sales
  acceptedAt: model.dateTime().nullable(), // When chef accepted the event
  acceptedBy: model.text().nullable(), // Chef who accepted (for multi-chef future)
  rejectionReason: model.text().nullable(), // Reason for rejection
  chefNotes: model.text().nullable(), // Chef's notes for acceptance/rejection
  
  // Email management fields
  sendAcceptanceEmail: model.boolean().default(true), // Chef preference for sending acceptance emails
  emailHistory: model.json().nullable(), // Track sent emails with timestamps and recipients
  lastEmailSentAt: model.dateTime().nullable(), // Last email activity timestamp
  customEmailRecipients: model.json().nullable(), // Additional email recipients for resends
  /**
   * Event-scoped one-time additional charges.
   * Stored as JSON rows using cents for amount.
   */
  additionalCharges: model.json().nullable(),

  /** Optional gratuity amount (set when sending receipt to host) */
  tipAmount: model.number().nullable(),
  /** How gratuity was provided, e.g. cash / Venmo / other */
  tipMethod: model.text().nullable(),

  /**
   * The storefront's key for one request submission (a double click, a retry after a lost response or a resent
   * form carry the same key): one request per key. Null for requests created without one (Admin, older clients).
   */
  submission_key: model.text().nullable(),
}).indexes([
  {
    on: ["submission_key"],
    unique: true,
    where: "submission_key IS NOT NULL",
  },
]).cascades({
  delete: [] // Add any cascading deletes if needed
})

export default ChefEvent

export type ChefEventType = {
  id: string
  status: 'pending' | 'confirmed' | 'cancelled' | 'completed'
  requestedDate: Date
  requestedTime: string
  partySize: number
  eventType: string
  experience_type_id?: string | null
  eventMenuId?: string | null
  locationType: 'customer_location' | 'chef_location'
  locationAddress?: string
  firstName: string
  lastName: string
  email: string
  phone?: string
  notes?: string
  attribution?: Record<string, unknown> | null
  menu?: { id: string }
  createdAt: Date
  updatedAt: Date
  totalPrice?: number
  depositPaid: boolean
  specialRequirements?: string
  estimatedDuration?: number
  timeZone?: string
  assignedChefId?: string
  // New fields for acceptance workflow
  productId?: string
  acceptedAt?: Date
  acceptedBy?: string
  rejectionReason?: string
  chefNotes?: string
  // Email management fields
  sendAcceptanceEmail?: boolean
  emailHistory?: Array<{
    type: string
    recipients: string[]
    notes?: string
    sentAt: string
    sentBy: string
  }>
  lastEmailSentAt?: Date
  customEmailRecipients?: string[]
  additionalCharges?: ChefEventAdditionalCharge[] | null
  tipAmount?: number | null
  tipMethod?: string | null
  submission_key?: string | null
}
