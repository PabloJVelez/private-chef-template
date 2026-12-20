import type { Client } from '@medusajs/js-sdk'

import {
  sortCalendarStatuses,
  type ChefEventCalendarStatus,
} from '../../lib/chef-event-calendar-status-params'

export type AdminChefEventAdditionalCharge = {
  id: string
  name: string
  /**
   * Amount in cents.
   */
  amount: number
  status: "pending" | "paid" | "void"
  paid_at?: string | null
  paid_order_id?: string | null
  notes?: string | null
  sort_order?: number | null
  created_at: string
  updated_at: string
}

export type MarketingAttributionTouch = {
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_content?: string
  utm_term?: string
  gclid?: string
  fbclid?: string
  landing_page: string
  referrer?: string
  seen_at: string
}

export type MarketingAttributionPayload = {
  first_touch?: MarketingAttributionTouch
  last_touch?: MarketingAttributionTouch
}

// Define the types for our chef events
export interface AdminChefEventDTO {
  id: string
  status: 'pending' | 'confirmed' | 'cancelled' | 'completed'
  requestedDate: Date
  requestedTime: string
  partySize: number
  eventType: string
  experience_type_id?: string | null
  templateProductId?: string
  eventMenuId?: string | null
  locationType: 'customer_location' | 'chef_location'
  locationAddress: string
  firstName: string
  lastName: string
  email: string
  phone?: string
  notes?: string
  attribution?: MarketingAttributionPayload | null
  totalPrice?: number
  depositPaid: boolean
  specialRequirements?: string
  estimatedDuration?: number
  /** IANA zone for interpreting `requestedDate` / Google sync (model default: America/Chicago) */
  timeZone?: string
  // New acceptance/rejection fields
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
  additionalCharges?: AdminChefEventAdditionalCharge[] | null
  /** Present on GET detail when productId is set (tickets remaining) */
  availableTickets?: number
  tipAmount?: number | null
  tipMethod?: string | null
  createdAt: Date
  updatedAt: Date
}

export interface AdminListChefEventsQuery {
  limit?: number
  offset?: number
  q?: string
  /** Legacy single status (equality). Ignored when `statuses` is set. */
  status?: string
  /**
   * Multi-status filter (server `statuses` query, comma-separated).
   * When set, takes precedence over `status`.
   */
  statuses?: ChefEventCalendarStatus[]
  eventType?: string
  locationType?: string
}

export interface AdminChefEventsResponse {
  chefEvents: AdminChefEventDTO[]
  count: number
  limit: number
  offset: number
}

/** A new pending request. The server sets its status, price and duration. */
export interface AdminCreateChefEventDTO {
  expectedPricePerPerson: number
  slotStart?: string
  requestedDate: string
  requestedTime: string
  partySize: number
  experience_type_id: string
  templateProductId: string
  locationType: 'customer_location' | 'chef_location'
  locationAddress: string
  firstName: string
  lastName: string
  email: string
  phone?: string
  notes?: string
  specialRequirements?: string
  depositPaid?: boolean
  /** Email the guest that the request was received. Sent only when true. */
  acknowledgeGuest?: boolean
  submission_key?: string
}

/** Reads, and creating a pending request: chef-core has no Admin route that changes an existing one. */
export class AdminChefEventsResource {
  constructor(private client: Client) {}

  /**
   * List chef events
   * @param query - Query parameters
   * @returns List of chef events
   */
  async list(query: AdminListChefEventsQuery = {}) {
    const { statuses, ...rest } = query
    const queryParams: Record<string, string | number> = {}
    if (rest.limit !== undefined) queryParams.limit = rest.limit
    if (rest.offset !== undefined) queryParams.offset = rest.offset
    if (rest.q) queryParams.q = rest.q
    if (rest.status && rest.status !== 'all') queryParams.status = rest.status
    if (rest.eventType && rest.eventType !== 'all') queryParams.eventType = rest.eventType
    if (rest.locationType && rest.locationType !== 'all') {
      queryParams.locationType = rest.locationType
    }
    if (statuses !== undefined && statuses.length > 0) {
      queryParams.statuses = sortCalendarStatuses(statuses).join(',')
    }
    return this.client.fetch<AdminChefEventsResponse>(`/admin/chef-events`, {
      method: 'GET',
      query: queryParams,
    })
  }

  /** Create a pending request */
  async create(data: AdminCreateChefEventDTO) {
    const response = await this.client.fetch<{ chefEvent: AdminChefEventDTO }>(`/admin/chef-events`, {
      method: 'POST',
      body: data,
    })
    return response.chefEvent
  }

  /**
   * Retrieve a chef event
   * @param id - Chef event ID
   * @returns Chef event details
   */
  async retrieve(id: string) {
    const response = await this.client.fetch<{ chefEvent: AdminChefEventDTO }>(`/admin/chef-events/${id}`, {
      method: 'GET',
    })
    return response.chefEvent
  }
}
