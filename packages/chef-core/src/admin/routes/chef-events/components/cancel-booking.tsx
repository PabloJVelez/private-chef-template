import { useState } from "react"
import { Button, FocusModal, Text, toast } from "@medusajs/ui"
import { refusalOf, useAdminCancelBookingMutation, useAdminFinishCancellationMutation } from "../../../hooks/chef-events"
import type { AdminRevisedChefEventDTO } from "../../../sdk/admin-chef-events"

const zoned = (iso: string | Date, timeZone?: string) =>
  new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timeZone || undefined })

/** Why this confirmed booking cannot be cancelled here, if it cannot (the server checks the same: changes.ts). */
export const cancelBookingBlocked = (event: AdminRevisedChefEventDTO): string | null =>
  event.reservationPending ? "Finish Acceptance first."
  : event.depositPaid ? "Deposit Paid is marked: cancelling a paid booking is not supported yet."
  : event.eventMenuId ? "An event menu is linked: cancelling it is not supported yet."
  : event.ticketSales?.sales.some((s) => s.order !== "none" && !s.settled) ? "Tickets are sold: refund and cancel their orders first."
  : event.ticketSalesUnreadable ? "Its ticket sales could not be read: reload first."
  : event.ticketSales?.sales.some((s) => s.order === "none" && !s.settled) ? "Tickets are held in a checkout: use Check Payments first."
  : event.productId && event.ticket?.state !== "ready" ? "The linked ticket or product could not be verified: cancelling it is not supported yet."
  : null

/**
 * Phase 4.5: cancel a confirmed booking (the template did it with the form's status). It frees the reserved time and
 * emails nobody. A lost answer is checked by sending the same command again: it cannot apply twice, and it also
 * finishes releasing the time.
 */
export const CancelBookingModal = ({ chefEvent, onClose }: { chefEvent: AdminRevisedChefEventDTO; onClose: () => void }) => {
  const [{ revision: expectedRevision, email: guest, occupiedStart, occupiedEnd, timeZone }] = useState(chefEvent)
  const cancel = useAdminCancelBookingMutation(chefEvent.id)
  const [problem, setProblem] = useState<{ message: string; uncertain: boolean }>()
  const cancelled = chefEvent.status === "cancelled"
  const stale = chefEvent.revision !== expectedRevision && !cancel.isPending && !problem
  const reviewOnly = cancelled || stale
  const ticketed = chefEvent.ticket?.state === "ready" ? chefEvent.ticket : null

  const submit = async () => {
    setProblem(undefined)
    try {
      await cancel.mutateAsync(expectedRevision)
      toast.success("Booking Cancelled", { description: `${ticketed ? "Ticket withdrawn and reservation released." : "Reservation released."} Contact the guest yourself. No cancellation email was sent.`, duration: 6000 })
      onClose()
    } catch (error) {
      const refusal = refusalOf(error)
      setProblem(refusal
        ? { message: refusal.message, uncertain: false }
        : { message: "We could not verify the result. Closing does not undo a cancellation. Review the booking or retry the same cancellation.", uncertain: true })
    }
  }

  return (
    <FocusModal open onOpenChange={(open) => !open && !cancel.isPending && onClose()}>
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title>Cancel Booking</FocusModal.Title>
        </FocusModal.Header>
        <FocusModal.Body className="overflow-y-auto p-6">
          <div className="mx-auto max-w-xl space-y-4">
            {cancelled ? (
              <p role="status">This booking is cancelled. Close this dialog to review the reservation status.</p>
            ) : stale ? (
              <p role="alert" className="text-ui-fg-error text-sm">This booking changed. Review the latest details before cancelling.</p>
            ) : (
              <>
                <p>
                  This cancels the confirmed booking and releases its reservation
                  {occupiedStart && occupiedEnd ? <> (<strong>{zoned(occupiedStart, timeZone)}</strong> to <strong>{zoned(occupiedEnd, timeZone)}</strong>, {timeZone})</> : null}.
                  This cannot be undone. Check availability before booking another event.
                </p>
                {ticketed && (
                  <p>
                    Its {ticketed.quantity} unsold {ticketed.quantity === 1 ? "ticket is" : "tickets are"} withdrawn first: the stock goes to zero and they can never be sold.
                    If anything was sold, reserved or paid, or that cannot be checked, the booking is not cancelled.
                  </p>
                )}
                <p><strong>The guest is not emailed.</strong> Contact <strong className="break-all">{guest}</strong> yourself to let them know.</p>
                <p className="text-ui-fg-subtle text-sm">The record is kept as cancelled, with its time, duration and price{ticketed ? ", and the ticket stays in Products as a draft" : ""}. No payment or refund is involved.</p>
              </>
            )}
            {!reviewOnly && problem && <p role="alert" className="text-ui-fg-error text-sm">{problem.message}</p>}
            <div className="flex justify-end space-x-2">
              <Button variant="secondary" onClick={onClose} disabled={cancel.isPending}>
                {reviewOnly || problem || cancel.isPending ? "Close" : "Keep Booking"}
              </Button>
              {!reviewOnly && (!problem || problem.uncertain) && (
                <Button variant="danger" onClick={submit} disabled={cancel.isPending} isLoading={cancel.isPending}>
                  {problem?.uncertain ? "Retry Cancellation" : "Cancel Booking"}
                </Button>
              )}
            </div>
          </div>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>
  )
}

/** A cancelled booking, and whether its time was released. */
export const CancelledBooking = ({ chefEvent }: { chefEvent: AdminRevisedChefEventDTO }) => {
  const finish = useAdminFinishCancellationMutation(chefEvent.id)
  const [problem, setProblem] = useState<string>()
  if (!chefEvent.acceptanceExecution && !chefEvent.acceptedAt) return null
  const range = chefEvent.occupiedStart && chefEvent.occupiedEnd
    ? `${zoned(chefEvent.occupiedStart, chefEvent.timeZone)} to ${zoned(chefEvent.occupiedEnd, chefEvent.timeZone)}` : "its reserved time"
  if (chefEvent.releaseStatus === "released")
    return (
      <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle px-4 py-3">
        <Text size="small">This booking was cancelled. Its reservation ({range}) was released{chefEvent.ticketStatus === "withdrawn" ? " and its unsold ticket was withdrawn" : ""}. Check current availability before rebooking.</Text>
      </div>
    )
  if (chefEvent.releaseStatus !== "pending")
    return (
      <div role="alert" className="rounded-md border border-ui-tag-orange-border bg-ui-tag-orange-bg px-4 py-3">
        <Text size="small" weight="plus">
          This booking was cancelled, but {chefEvent.ticketStatus === "unverified" ? "its ticket" : "the reservation release"} could not be verified.
        </Text>
        <Text size="small">
          {chefEvent.ticketStatus === "unverified" && chefEvent.timeReleased
            ? "Its time was released. The ticket may have been changed or deleted in Products. Contact support."
            : "Contact support before rebooking. Do not assume this time is available."}
        </Text>
      </div>
    )
  const ticketPending = chefEvent.ticketStatus === "pending"
  const run = async () => {
    setProblem(undefined)
    try {
      await finish.mutateAsync(undefined)
      toast.success("Cancellation Finished", { description: `${ticketPending ? "Ticket withdrawn and reservation released." : "Reservation released."} No cancellation email was sent.`, duration: 6000 })
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? "The answer was lost. Finish it again: it cannot apply twice.")
    }
  }
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ui-tag-orange-border bg-ui-tag-orange-bg px-4 py-3">
      <div className="space-y-1">
        <Text size="small" weight="plus">
          This booking is cancelled, but {chefEvent.timeReleased ? "its ticket has stock again" : ticketPending ? `its ticket is not withdrawn and its time (${range}) is still blocked` : `its time (${range}) is still blocked`}.
        </Text>
        <Text size="small">Finish the cancellation to {chefEvent.timeReleased ? "withdraw the ticket" : ticketPending ? "withdraw the ticket and release this reservation" : "release this reservation"}. No cancellation email will be sent.</Text>
        {problem && <Text size="small" className="text-ui-fg-error" role="alert">{problem}</Text>}
      </div>
      <Button size="small" onClick={run} isLoading={finish.isPending}>Finish Cancellation</Button>
    </div>
  )
}
