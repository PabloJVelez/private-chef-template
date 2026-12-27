import type { Client } from '@medusajs/js-sdk'

import type { EventChanges } from '../../lib/chef-event-changes'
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

/** One checkout or order of a booking's tickets. The order and its payment are separate facts. */
export type AdminTicketSale = {
  cartId: string | null
  orderId: string | null
  displayId: number | null
  order: 'none' | 'placed' | 'cancelled'
  seats: number
  cents: number
  email: string | null
  expiresAt: string | null
  payment: 'none' | 'awaiting' | 'authorized' | 'captured' | 'partially_refunded' | 'refund_pending' | 'refunded' | 'voided' | 'unresolved'
  /** Captured and not refunded */
  paidCents: number
  problem: string | null
  settled: boolean
  /** What the buyer was emailed about this order's money. Empty unless it was bought while receipts were on */
  mail: AdminTicketMail[]
}
/** `accepted` is the email service's answer, not proof of arrival. `missing`: due, and not queued yet */
export type AdminTicketMail = {
  kind: 'receipt' | 'refund'
  cents: number
  state: 'missing' | 'queued' | 'accepted' | 'failed' | 'uncertain' | 'stopped' | 'off'
  retrying: boolean
  needsCheck: boolean
  at: string | null
}
export type AdminTicketSales = {
  checkoutUrl?: string
  stripeMode?: 'test' | 'live'
  available: boolean
  open: boolean
  blocked: string | null
  problem: string | null
  seats: { total: number; sold: number; held: number; left: number }
  currency: string
  soldCents: number
  leftCents: number
  /** Whether buyers are emailed a receipt and refund notices */
  receipts: boolean
  sales: AdminTicketSale[]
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
  /** Set while an acceptance is in progress (and kept on the accepted event): the attempt that owns it */
  acceptanceExecution?: string | null
  reservationPending?: boolean
  /** A cancelled booking whose ticket is not withdrawn or whose reserved time is not released yet */
  releasePending?: boolean
  /** Released: the time, and the ticket withdrawn if there was one. Concerns this booking only, not the current availability of the time. */
  releaseStatus?: 'pending' | 'released' | 'unverified'
  /** The two parts of it, for the message */
  timeReleased?: boolean
  ticketStatus?: 'pending' | 'withdrawn' | 'unverified'
  /** The time an accepted event protects, buffers included */
  occupiedStart?: string | null
  occupiedEnd?: string | null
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
  /** The booking's draft ticket (GET detail, when productId is set) */
  ticket?: { state: 'ready'; status: string; quantity: number; unitPrice: number; currency: string; unallocatedCents: number } | { state: 'unverified' } | { state: 'withdrawn' }
  /** Phase 5.2D: absent unless the store has the isolated ticket checkout or this booking has a sale */
  ticketSales?: AdminTicketSales
  /** Its sales and payment records could not be read: unknown, not none */
  ticketSalesUnreadable?: true
  availableTickets?: number
  tipAmount?: number | null
  tipMethod?: string | null
  createdAt: Date
  updatedAt: Date
}

/** A request as its detail route returns it. `revision` names this exact version in the next change. */
export type AdminRevisedChefEventDTO = AdminChefEventDTO & { revision: string }

type Arrival = { date: string; time: string; timezone: string; instant: string }
export interface AdminReschedulePreview {
  reference: string
  expiresAt: string
  eventId: string
  current: Arrival
  proposed: Arrival
  reserved: false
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

/** Reads, creating a pending request, and the changes a pending one allows. */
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
    const response = await this.client.fetch<{ chefEvent: AdminRevisedChefEventDTO }>(`/admin/chef-events/${id}`, {
      method: 'GET',
    })
    return response.chefEvent
  }

  private change<T = unknown>(path: string, body: object, signal?: AbortSignal) {
    return this.client.fetch<{ chefEvent: AdminRevisedChefEventDTO } & T>(`/admin/chef-events/${path}`, { method: 'POST', body, signal })
  }

  /** Change the details of a pending request: only the fields given */
  update(id: string, expectedRevision: string, changes: EventChanges) {
    return this.change(id, { ...changes, expectedRevision })
  }

  /** Reject a pending request. `guestEmail` is `off` when nobody will tell the guest */
  reject(id: string, data: { expectedRevision: string; rejectionReason: string; chefNotes?: string }) {
    return this.change<{ guestEmail: 'queued' | 'off' }>(`${id}/reject`, data)
  }

  /** Cancel a confirmed booking and free its reserved time. The guest is not emailed. A repeat cannot apply twice */
  cancelBooking(id: string, expectedRevision: string) {
    return this.change<{ replayed: boolean }>(`${id}/cancel-booking`, { expectedRevision }, AbortSignal.timeout(15_000))
  }

  /** Release the time of a cancelled booking whose cancellation did not finish */
  finishCancellation(id: string) {
    return this.change<{ replayed: boolean }>(`${id}/cancellation/finish`, {}, AbortSignal.timeout(15_000))
  }

  /** Open or stop a confirmed booking's isolated ticket checkout. Stopping keeps every sale */
  setTicketSales(id: string, open: boolean, stripeMode?: 'test' | 'live') {
    return this.client.fetch<{ ticketSales?: AdminTicketSales }>(`/admin/chef-events/${id}/ticket-sales`, { method: 'POST', body: { open, stripeMode }, signal: AbortSignal.timeout(15_000) })
  }

  /** Refund what is left of one ticket order and cancel it. A repeat cannot refund twice */
  refundTicketOrder(id: string, data: { orderId: string; expectedRefundCents: number }) {
    return this.client.fetch<{ refund: 'none' | 'done' | 'pending'; ticketSales?: AdminTicketSales }>(`/admin/chef-events/${id}/ticket-sales/refund`, { method: 'POST', body: data, signal: AbortSignal.timeout(60_000) })
  }

  /** Compare active checkouts and orders of this booking with Stripe. Never charges or refunds */
  checkTicketSales(id: string) {
    return this.client.fetch<{ unanswered: number; authorizationHolds: string[]; ticketSales?: AdminTicketSales }>(`/admin/chef-events/${id}/ticket-sales/check`, { method: 'POST', body: {}, signal: AbortSignal.timeout(60_000) })
  }

  /** Cancel a pending request. The guest is not emailed */
  cancel(id: string, expectedRevision: string) {
    return this.change(`${id}/cancel`, { expectedRevision })
  }

  /** Accept a pending request at the total shown, protecting its time. Sending the same key again cannot accept twice */
  accept(id: string, data: { expectedRevision: string; expectedTotalPrice: number; expectedDurationMinutes: number; expectedTicketsEnabled: boolean; requestKey: string; chefNotes?: string; emailGuest: boolean }) {
    return this.change<{ guestEmail: 'queued' | 'off'; replayed: boolean }>(`${id}/accept`, data)
  }

  /** Finish an acceptance that was interrupted: it is confirmed, or returns to pending if its time was taken */
  resumeAcceptance(id: string) {
    return this.change<{ guestEmail: 'queued' | 'off'; replayed: boolean }>(`${id}/acceptance/resume`, {})
  }

  /** What moving a pending request to an offered time would do */
  previewReschedule(data: { eventId: string; date: string; slotStart: string }) {
    return this.client.fetch<AdminReschedulePreview>(`/admin/chef-events/schedule-edit/preview`, { method: 'POST', body: data })
  }

  /** Save a preview. Sending it again cannot move the event twice */
  confirmReschedule(reference: string) {
    return this.change(`schedule-edit/confirm`, { reference })
  }

  /** Whether a confirmation was saved, when its answer was lost */
  recoverReschedule(reference: string) {
    return this.change<{ saved: boolean }>(`schedule-edit/recover`, { reference })
  }
}
