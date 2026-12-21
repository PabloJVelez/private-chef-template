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
      toast.success("Event Accepted", {
        description: guestEmail === "queued" ? "Its time is protected. A confirmation email is queued for the guest." : "Its time is protected. The guest was not emailed.",
        duration: 6000,
      })
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? "The answer was lost. Finish it again: it cannot apply twice.")
    }
  }
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ui-tag-orange-border bg-ui-tag-orange-bg px-4 py-3">
      <div className="space-y-1">
        <Text size="small" weight="plus">This request is being accepted, but that did not finish.</Text>
        <Text size="small">Finish it to confirm the event. If its time was taken meanwhile, it goes back to pending instead. Nothing else can change it until then.</Text>
        {problem && <Text size="small" className="text-ui-fg-error" role="alert">{problem}</Text>}
      </div>
      <Button size="small" onClick={finish} isLoading={resume.isPending}>Finish Acceptance</Button>
    </div>
  )
}
