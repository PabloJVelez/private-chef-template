import { useState } from "react"
import { Button, FocusModal, Label, Textarea, toast } from "@medusajs/ui"
import { refusalOf, useAdminCancelChefEventMutation, useAdminRejectChefEventMutation } from "../../../hooks/chef-events"
import { useEmailEnabled } from "../../../hooks/chef-workspace"
import type { AdminRevisedChefEventDTO } from "../../../sdk/admin-chef-events"

/** The template's Reject modal, and Cancel as its own action (the template's was a status option in the form). */
export const EndEventModal = ({ action, chefEvent, onClose }: { action: "reject" | "cancel"; chefEvent: AdminRevisedChefEventDTO; onClose: () => void }) => {
  // The version the chef was looking at when deciding
  const [{ revision: expectedRevision, email: recipient }] = useState(chefEvent)
  const [rejectionReason, setRejectionReason] = useState("")
  const [chefNotes, setChefNotes] = useState("")
  const [problem, setProblem] = useState<string>()
  const reject = useAdminRejectChefEventMutation(chefEvent.id)
  const cancel = useAdminCancelChefEventMutation(chefEvent.id)
  const emailEnabled = useEmailEnabled()
  const pending = reject.isPending || cancel.isPending
  const stale = chefEvent.revision !== expectedRevision
  const rejecting = action === "reject"
  const title = rejecting ? "Reject Event" : "Cancel Event"

  const submit = async () => {
    if (rejecting && !rejectionReason.trim()) return setProblem("Rejection reason is required")
    setProblem(undefined)
    try {
      if (rejecting) {
        const { guestEmail } = await reject.mutateAsync({ expectedRevision, rejectionReason: rejectionReason.trim(), chefNotes: chefNotes.trim() || undefined })
        toast.success("Event Rejected", {
          description: guestEmail === "queued" ? "An email with your reason is queued for the guest." : "Email is off, so the guest was not told. Contact them yourself.",
          duration: 5000,
        })
      } else {
        await cancel.mutateAsync(expectedRevision)
        toast.success("Event Cancelled", { description: "The request is kept as cancelled. The guest was not emailed.", duration: 5000 })
      }
      onClose()
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? "The answer was lost. If the event still shows as pending, try again: it cannot be applied twice.")
    }
  }

  return (
    <FocusModal open onOpenChange={(open) => !open && !pending && onClose()}>
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title>{title}</FocusModal.Title>
        </FocusModal.Header>
        <FocusModal.Body className="overflow-y-auto p-6">
          <div className="mx-auto max-w-xl space-y-4">
            {stale ? (
              <p role="alert" className="text-ui-fg-error text-sm">This request changed. Review the latest details before deciding.</p>
            ) : rejecting ? (
              <p>
                This will reject the event.{" "}
                {emailEnabled === false
                  ? "Email is off for this store, so the guest will not be told. Contact them yourself."
                  : <>{emailEnabled ? "The reason below will be emailed to" : "If email is enabled, the reason below will be emailed to"} <strong className="inline-block max-w-full break-all">{recipient}</strong>.</>}{" "}
                It cannot be reopened.
              </p>
            ) : (
              <p>This will cancel the request. The guest is not emailed and it cannot be reopened. The record is kept: filter the calendar by Cancelled to see it.</p>
            )}
            {rejecting && (
              <>
                <div>
                  <Label htmlFor="rejection-reason">Rejection Reason *{emailEnabled === false ? "" : " (the guest reads this)"}</Label>
                  <Textarea id="rejection-reason" placeholder="Please provide a reason for rejecting this event..." value={rejectionReason} onChange={(e) => { setRejectionReason(e.target.value); setProblem(undefined) }} />
                </div>
                <div>
                  <Label htmlFor="rejection-notes">Chef Notes (Optional, private)</Label>
                  <Textarea id="rejection-notes" placeholder="Only you see these notes." value={chefNotes} onChange={(e) => setChefNotes(e.target.value)} />
                </div>
              </>
            )}
            {!stale && problem && <p role="alert" className="text-ui-fg-error text-sm">{problem}</p>}
            <div className="flex justify-end space-x-2">
              <Button variant="secondary" onClick={onClose} disabled={pending}>{rejecting ? "Cancel" : "Keep Event"}</Button>
              {stale && !pending ? (
                // Seen first, then decided again: never one click past the newer version
                <Button variant="secondary" onClick={onClose}>Review Latest Details</Button>
              ) : (
                <Button variant="danger" onClick={submit} disabled={pending} isLoading={pending}>{title}</Button>
              )}
            </div>
          </div>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>
  )
}
