import { useEffect, useState } from "react"
import { Button, Checkbox, FocusModal, Label, Textarea, toast } from "@medusajs/ui"
import { refusalOf, useAdminAcceptChefEventMutation } from "../../../hooks/chef-events"
import { GOOGLE_UNVERIFIED } from "../../../../lib/acceptance-messages"
import { useAdminRetrieveExperienceType } from "../../../hooks/experience-types"
import { useWorkspaceNotifications } from "../../../hooks/chef-workspace"
import type { AdminRevisedChefEventDTO } from "../../../sdk/admin-chef-events"

const usd = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" })

/** When the event starts, in its own time zone, as the guest asked for it. */
export const arrivalText = (event: AdminRevisedChefEventDTO) =>
  new Date(event.requestedDate).toLocaleString("en-US", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: event.timeZone || undefined,
  }) + (event.timeZone ? ` (${event.timeZone})` : "")

/**
 * The template's Accept modal (BTS-34). Accepting confirms the event at the total shown and
 * protects its time. One click is one acceptance: its key is sent again with every retry, so it cannot apply twice.
 */
export const AcceptEventModal = ({ chefEvent, onClose }: { chefEvent: AdminRevisedChefEventDTO; onClose: () => void }) => {
  // What the chef was looking at when deciding, and this click's key
  const [{ revision: expectedRevision, email: recipient, totalPrice }] = useState(chefEvent)
  const [requestKey] = useState(() => crypto.randomUUID())
  const experience = useAdminRetrieveExperienceType(chefEvent.experience_type_id ?? "")
  const [reviewed, setReviewed] = useState<number>()
  const [submitted, setSubmitted] = useState<{ minutes: number; email: boolean; tickets: boolean }>()
  const settings = useWorkspaceNotifications()
  const emailEnabled = settings.data?.email_enabled
  const current = settings.isSuccess && !settings.isFetching ? settings.data.tickets_enabled : undefined
  // Do not silently replace the decision under an open dialog when the query refreshes.
  const [reviewedTickets, setReviewedTickets] = useState<boolean>()
  useEffect(() => {
    if (typeof current === "boolean") setReviewedTickets((previous) => previous ?? current)
  }, [current])
  const tickets = submitted?.tickets ?? reviewedTickets
  const settingsReady = typeof current === "boolean" && tickets === current
  const [emailGuest, setEmailGuest] = useState(true)
  const [chefNotes, setChefNotes] = useState("")
  const [problem, setProblem] = useState<{ message: string; uncertain: boolean; retry?: boolean }>()
  const accept = useAdminAcceptChefEventMutation(chefEvent.id)
  // A refusal or a lost answer is shown as it is, not as "this request changed" (the request is read again after either)
  const stale = chefEvent.revision !== expectedRevision && !accept.isPending && !problem
  const total = Number(totalPrice)
  // A lost response must replay exactly what was submitted, even if settings were reloaded.
  const minutes = submitted?.minutes ?? experience.data?.duration_minutes
  const changed = minutes !== chefEvent.estimatedDuration
  const ready = settingsReady && !!minutes && !experience.isFetching && !experience.isError && (!changed || reviewed === minutes)

  const submit = async () => {
    if (!minutes || tickets === undefined || (!submitted && !ready)) return
    const choice = submitted ?? { minutes, tickets, email: emailEnabled === true && emailGuest }
    setSubmitted(choice)
    setProblem(undefined)
    try {
      const { guestEmail } = await accept.mutateAsync({
        expectedRevision,
        expectedTotalPrice: total,
        expectedDurationMinutes: choice.minutes,
        expectedTicketsEnabled: choice.tickets,
        requestKey,
        chefNotes: chefNotes.trim() || undefined,
        emailGuest: choice.email,
      })
      toast.success("Event Accepted", {
        description: guestEmail === "queued" ? "Its time is protected. A confirmation email is queued for the guest." : "Its time is protected. The guest was not emailed: contact them yourself.",
        duration: 6000,
      })
      onClose()
    } catch (error) {
      const refusal = refusalOf(error)
      setProblem(refusal
        // Google Calendar could not be checked: nothing was started, so the same acceptance can be tried again.
        ? { message: refusal.message, uncertain: false, retry: refusal.message === GOOGLE_UNVERIFIED }
        : { message: "The answer was lost. Check the result: it repeats this same acceptance, which cannot apply twice.", uncertain: true })
    }
  }

  return (
    <FocusModal open onOpenChange={(open) => !open && !accept.isPending && onClose()}>
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title>Accept Event</FocusModal.Title>
        </FocusModal.Header>
        <FocusModal.Body className="overflow-y-auto p-6">
          <div className="mx-auto max-w-xl space-y-4">
            {stale ? (
              <p role="alert" className="text-ui-fg-error text-sm">This request changed. Review the latest details before deciding.</p>
            ) : (
              <>
                <p>
                  This confirms the event for <strong>{arrivalText(chefEvent)}</strong>, {chefEvent.partySize} guests, at{" "}
                  <strong>{usd(total)}</strong>, and reserves its time, preparation and travel included. Other requests can then no
                  longer be booked over it. It cannot be undone here.
                </p>
                {!minutes || (!submitted && experience.isError) ? (
                  <p role="status">{experience.isFetching ? "Checking duration…" : "Duration unavailable. Check the experience before accepting."}</p>
                ) : changed ? (
                  <div className="flex items-start gap-2">
                    <Checkbox id="review-duration" checked={reviewed === minutes} disabled={!!submitted}
                      onCheckedChange={(value) => setReviewed(value === true ? minutes : undefined)} />
                    <Label htmlFor="review-duration">
                      {chefEvent.estimatedDuration ? `This request was for ${chefEvent.estimatedDuration} minutes. ` : ""}
                      Use the current duration of {minutes} minutes for this booking.
                    </Label>
                  </div>
                ) : <p>Duration: {minutes} minutes.</p>}
                {!submitted && !settingsReady ? (
                  settings.isFetching || settings.isPending ? <p role="status">Checking ticket settings…</p> :
                  typeof current !== "boolean" ? (
                    <div role="alert" className="space-y-2">
                      <p>Ticket settings unavailable. Check them before accepting.</p>
                      <Button variant="secondary" onClick={() => void settings.refetch()}>Retry Settings</Button>
                    </div>
                  ) : <p role="alert">Ticket settings changed. Close and reopen Accept to review them.</p>
                ) : (
                  <p className="text-ui-fg-subtle text-sm">{tickets
                    ? `A draft with ${chefEvent.partySize} digital tickets is created. It is not for sale and the guest gets no link. If the booking is cancelled before anything is sold, its tickets are withdrawn. Arrange payment with the guest yourself.`
                    : "No ticket or payment link is created. Arrange payment with the guest yourself."}</p>
                )}
              </>
            )}
            {emailEnabled === false ? (
              <p className="text-sm">Email is off for this store, so the guest will not be told. Contact them yourself.</p>
            ) : (
              <div className="flex items-start gap-2">
                <Checkbox id="accept-email-guest" checked={emailGuest} onCheckedChange={(v) => setEmailGuest(v === true)} disabled={accept.isPending || !!problem} />
                <Label htmlFor="accept-email-guest" className="text-sm">
                  Email a confirmation to <strong className="break-all">{recipient}</strong>
                  {emailEnabled ? "" : " (if email is enabled)"}
                </Label>
              </div>
            )}
            <div>
              <Label htmlFor="accept-notes">Chef Notes (Optional, private)</Label>
              <Textarea id="accept-notes" placeholder="Only you see these notes." value={chefNotes} onChange={(e) => setChefNotes(e.target.value)} disabled={accept.isPending || !!problem} />
            </div>
            {problem && <p role="alert" className="text-ui-fg-error text-sm">{problem.message}</p>}
            <div className="flex justify-end space-x-2">
              <Button variant="secondary" onClick={onClose} disabled={accept.isPending}>{problem && !problem.uncertain ? "Close" : "Cancel"}</Button>
              {problem?.retry ? (
                <Button onClick={submit} isLoading={accept.isPending}>Try Again</Button>
              ) : problem && !problem.uncertain ? null : stale ? (
                <Button variant="secondary" onClick={onClose}>Review Latest Details</Button>
              ) : problem?.uncertain ? (
                <Button onClick={submit} isLoading={accept.isPending}>Check Result</Button>
              ) : (
                <Button onClick={submit} disabled={accept.isPending || !ready || !(total > 0)} isLoading={accept.isPending}>Accept at {usd(total)}</Button>
              )}
            </div>
          </div>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>
  )
}
