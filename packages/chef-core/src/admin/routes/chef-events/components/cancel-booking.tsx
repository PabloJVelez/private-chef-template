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
  : event.productId || event.eventMenuId ? "A ticket, product or event menu is linked: cancelling it is not supported yet."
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
  const stale = chefEvent.revision !== expectedRevision && !cancel.isPending && !problem

  const submit = async () => {
    setProblem(undefined)
    try {
      await cancel.mutateAsync(expectedRevision)
      toast.success("Booking Cancelled", { description: "Its time is free to book again. The guest was not emailed: contact them yourself.", duration: 6000 })
      onClose()
    } catch (error) {
      const refusal = refusalOf(error)
      setProblem(refusal
        ? { message: refusal.message, uncertain: false }
        : { message: "The answer was lost. Check the result: it repeats this same cancellation, which cannot apply twice.", uncertain: true })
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
            {stale ? (
              <p role="alert" className="text-ui-fg-error text-sm">This booking changed. Review the latest details before cancelling.</p>
            ) : (
              <>
                <p>
                  This cancels the confirmed booking and frees its reserved time
                  {occupiedStart && occupiedEnd ? <> (<strong>{zoned(occupiedStart, timeZone)}</strong> to <strong>{zoned(occupiedEnd, timeZone)}</strong>, {timeZone})</> : null},
                  so it can be booked again. It cannot be undone here.
                </p>
                <p><strong>The guest is not emailed.</strong> Contact <strong className="break-all">{guest}</strong> yourself to let them know.</p>
                <p className="text-ui-fg-subtle text-sm">The record is kept as cancelled, with its time, duration and price. No payment or refund is involved.</p>
              </>
            )}
            {!stale && problem && <p role="alert" className="text-ui-fg-error text-sm">{problem.message}</p>}
            <div className="flex justify-end space-x-2">
              <Button variant="secondary" onClick={onClose} disabled={cancel.isPending}>{problem && !problem.uncertain ? "Close" : "Keep Booking"}</Button>
              {stale ? (
                <Button variant="secondary" onClick={onClose}>Review Latest Details</Button>
              ) : problem?.uncertain ? (
                <Button onClick={submit} isLoading={cancel.isPending}>Check Result</Button>
              ) : !problem ? (
                <Button variant="danger" onClick={submit} disabled={cancel.isPending} isLoading={cancel.isPending}>Cancel Booking</Button>
              ) : null}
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
  if (!chefEvent.acceptanceExecution || !chefEvent.acceptedAt) return null
  const range = chefEvent.occupiedStart && chefEvent.occupiedEnd
    ? `${zoned(chefEvent.occupiedStart, chefEvent.timeZone)} to ${zoned(chefEvent.occupiedEnd, chefEvent.timeZone)}` : "its reserved time"
  if (!chefEvent.releasePending)
    return (
      <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle px-4 py-3">
        <Text size="small">This booking was cancelled. Its reserved time ({range}) is free to book again.</Text>
      </div>
    )
  const run = async () => {
    setProblem(undefined)
    try {
      await finish.mutateAsync(undefined)
      toast.success("Cancellation Finished", { description: "Its time is free to book again. No email was sent.", duration: 6000 })
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? "The answer was lost. Finish it again: it cannot apply twice.")
    }
  }
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ui-tag-orange-border bg-ui-tag-orange-bg px-4 py-3">
      <div className="space-y-1">
        <Text size="small" weight="plus">This booking is cancelled, but its time ({range}) is still blocked.</Text>
        <Text size="small">The cancellation did not finish. Finish it to free the time. No email is sent.</Text>
        {problem && <Text size="small" className="text-ui-fg-error" role="alert">{problem}</Text>}
      </div>
      <Button size="small" onClick={run} isLoading={finish.isPending}>Finish Cancellation</Button>
    </div>
  )
}
