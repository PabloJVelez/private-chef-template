import { useState } from "react"
import { Button, Text, toast } from "@medusajs/ui"
import { refusalOf, useAdminResumeAcceptanceMutation } from "../../../hooks/chef-events"
import type { AdminRevisedChefEventDTO } from "../../../sdk/admin-chef-events"

const zoned = (iso: string, timeZone?: string) =>
  new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timeZone || undefined })

/** The time an accepted event protects, buffers included. */
export const AcceptedTime = ({ chefEvent }: { chefEvent: AdminRevisedChefEventDTO }) =>
  chefEvent.occupiedStart && chefEvent.occupiedEnd ? (
    <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle px-4 py-3">
      <Text size="small">
        Accepted{chefEvent.acceptedAt ? ` on ${zoned(String(chefEvent.acceptedAt), chefEvent.timeZone)}` : ""}. Reserved from{" "}
        {zoned(chefEvent.occupiedStart, chefEvent.timeZone)} to {zoned(chefEvent.occupiedEnd, chefEvent.timeZone)}, preparation and travel included.
      </Text>
    </div>
  ) : null

/**
 * A request whose acceptance stopped part-way (a lost answer, a closed tab, a restart). Finishing it runs that same
 * acceptance again: it is confirmed, or, if its time was taken meanwhile, it returns to pending. It cannot apply twice.
 */
export const AcceptanceInProgress = ({ chefEvent }: { chefEvent: AdminRevisedChefEventDTO }) => {
  const resume = useAdminResumeAcceptanceMutation(chefEvent.id)
  const [problem, setProblem] = useState<string>()
  const finish = async () => {
    setProblem(undefined)
    try {
      const { guestEmail } = await resume.mutateAsync(undefined)
      if (chefEvent.reservationPending) {
        toast.success("Reservation updated", { description: "The confirmed time is protected. No new email was queued." })
        return
      }
      toast.success("Event Accepted", {
        description: guestEmail === "queued" ? "Its time is protected. A confirmation email is queued for the guest." : "Its time is protected. The guest was not emailed.",
        duration: 6000,
      })
    } catch (error) {
      const refusal = refusalOf(error)
      // A conflict can restore the pending form and remove this panel during the refetch.
      if (refusal?.status === 409) toast.error("Acceptance not completed", { description: refusal.message, duration: 8000 })
      else setProblem(refusal?.message ?? "The answer was lost. Finish it again: it cannot apply twice.")
    }
  }
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ui-tag-orange-border bg-ui-tag-orange-bg px-4 py-3">
      <div className="space-y-1">
        {chefEvent.reservationPending ? (
          <Text size="small">This event is confirmed and its time is protected. Finish updating the reservation without sending another email.</Text>
        ) : (
          <Text size="small">Acceptance was interrupted. Finish it to confirm the event. If the time is no longer available as reviewed, the request goes back to pending.</Text>
        )}
        {problem && <Text size="small" className="text-ui-fg-error" role="alert">{problem}</Text>}
      </div>
      <Button size="small" onClick={finish} isLoading={resume.isPending}>Finish Acceptance</Button>
    </div>
  )
}
