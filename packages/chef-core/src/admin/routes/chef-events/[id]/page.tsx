import { defineRouteConfig } from "@medusajs/admin-sdk"
import { useState } from "react"
import { Badge, Button, Container, Heading } from "@medusajs/ui"
import { useParams, type UIMatch } from "react-router-dom"
import { ChefEventEditForm } from "../components/chef-event-edit-form"
import { EndEventModal } from "../components/end-event-modal"
import { AcceptEventModal } from "../components/accept-event-modal"
import { AcceptanceInProgress, AcceptedTime, BookingTicket } from "../components/acceptance-status"
import { CancelBookingModal, CancelledBooking, cancelBookingBlocked } from "../components/cancel-booking"
import { TicketSales } from "../components/ticket-sales"
import { ChefEventDetails } from "../components/chef-event-details"
import { MenuDetails } from "../components/menu-details"
import { AttributionDetails } from "../components/attribution-details"
import { useAdminRetrieveChefEvent } from "../../../hooks/chef-events"
import type { AdminChefEventDTO } from "../../../sdk/admin-chef-events"
import { STATUS_COLORS, statusOptions } from "../schemas"

const chefEventDisplayName = (event: AdminChefEventDTO) => {
  const parts = [event.firstName, event.lastName].filter(Boolean)
  const name = parts.join(" ").trim()
  return name.length > 0 ? name : event.email
}

const ChefEventDetailBreadcrumb = (props: UIMatch<unknown>) => {
  const id = props.params?.id as string | undefined
  const { data: chefEvent } = useAdminRetrieveChefEvent(id ?? "", { enabled: Boolean(id) })
  if (!chefEvent) {
    return null
  }
  return <span>{chefEventDisplayName(chefEvent)}</span>
}

/**
 * The template's event page. A pending request can be edited, rescheduled, accepted, rejected and cancelled; any other is
 * shown as recorded. A request whose acceptance did not finish can only be finished. Tickets, receipts, customizing the
 * menu and resending email belong to later phases: no route does them.
 */
const ChefEventDetailPage = () => {
  const { id } = useParams<{ id: string }>()
  const { data: chefEvent, isLoading } = useAdminRetrieveChefEvent(id!)
  const [endBlocked, setEndBlocked] = useState(false)
  const [ending, setEnding] = useState<"accept" | "reject" | "cancel" | "cancel-booking" | null>(null)

  if (isLoading) {
    return (
      <Container className="p-6">
        <div>Loading...</div>
      </Container>
    )
  }

  if (!chefEvent) {
    return (
      <Container className="p-6">
        <div>Chef event not found</div>
      </Container>
    )
  }

  // Being accepted: nothing else may change it until that acceptance is finished
  const accepting = chefEvent.status === "pending" && Boolean(chefEvent.acceptanceExecution)
  const isPending = chefEvent.status === "pending" && !accepting
  const Body = isPending ? ChefEventEditForm : ChefEventDetails
  const booked = chefEvent.status === "confirmed" && Boolean(chefEvent.acceptanceExecution)
  const bookingBlocked = booked ? cancelBookingBlocked(chefEvent) : null
  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <div className="flex items-center gap-3">
          <Heading level="h1">
            Chef Event - {chefEventDisplayName(chefEvent)}
          </Heading>
          <Badge color={STATUS_COLORS[chefEvent.status]}>
            {statusOptions.find((option) => option.value === chefEvent.status)?.label ?? chefEvent.status}
          </Badge>
        </div>
        {isPending && (
          <div className="flex items-center gap-2">
            {endBlocked && <span className="text-sm text-ui-fg-subtle">Save or discard edits before deciding on the request.</span>}
            <Button variant="secondary" size="small" disabled={endBlocked} onClick={() => setEnding("cancel")}>
              Cancel Event
            </Button>
            <Button variant="danger" size="small" disabled={endBlocked} onClick={() => setEnding("reject")}>
              Reject Event
            </Button>
            <Button size="small" disabled={endBlocked} onClick={() => setEnding("accept")}>
              Accept Event
            </Button>
          </div>
        )}
        {booked && (
          <div className="flex items-center gap-2">
            {bookingBlocked && <span className="text-sm text-ui-fg-subtle">{bookingBlocked}</span>}
            <Button variant="danger" size="small" disabled={Boolean(bookingBlocked)} onClick={() => setEnding("cancel-booking")}>
              Cancel Booking
            </Button>
          </div>
        )}
      </div>

      <div className="p-6 space-y-6">
        {(accepting || chefEvent.reservationPending) && <AcceptanceInProgress chefEvent={chefEvent} />}
        {chefEvent.status === "confirmed" && <AcceptedTime chefEvent={chefEvent} />}
        {chefEvent.status === "confirmed" && <BookingTicket chefEvent={chefEvent} />}
        {chefEvent.ticketSales && <TicketSales chefEvent={chefEvent} />}
        {chefEvent.ticketSalesUnreadable && (
          <p role="alert" className="rounded-md border border-ui-tag-orange-border bg-ui-tag-orange-bg p-4 text-sm text-ui-tag-orange-text">
            This booking's ticket sales could not be read, so tickets may be sold or held. Reload the page before deciding anything about it.
          </p>
        )}
        {chefEvent.status === "cancelled" && <CancelledBooking chefEvent={chefEvent} />}
        <Body
          key={chefEvent.id}
          onEndBlockedChange={setEndBlocked}
          chefEvent={chefEvent}
          marketingTabExtra={<AttributionDetails attribution={chefEvent.attribution} />}
          menuTabExtra={
            <MenuDetails templateProductId={chefEvent.templateProductId} eventMenuId={chefEvent.eventMenuId} />
          }
        />
      </div>

      {/* Block opening on unsaved edits, but keep an open decision pinned to its original revision. */}
      {/* stays open once opened, even if the request is read again as accepted: a lost answer is resolved in it */}
      {ending === "accept" && <AcceptEventModal chefEvent={chefEvent} onClose={() => setEnding(null)} />}
      {ending === "cancel-booking" && <CancelBookingModal chefEvent={chefEvent} onClose={() => setEnding(null)} />}
      {isPending && (ending === "reject" || ending === "cancel") && <EndEventModal action={ending} chefEvent={chefEvent} onClose={() => setEnding(null)} />}
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Chef Event Details",
})

export const handle = {
  breadcrumb: (match: UIMatch<unknown>) => <ChefEventDetailBreadcrumb {...match} />,
}

export default ChefEventDetailPage
