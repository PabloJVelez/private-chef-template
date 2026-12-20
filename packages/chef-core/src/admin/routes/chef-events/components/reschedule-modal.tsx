import { useState } from "react"
import { DateTime } from "luxon"
import { Button, FocusModal, Input, Label, Text, toast } from "@medusajs/ui"
import { useAdminArrivalTimes } from "../../../hooks/availability"
import {
  refusalOf,
  useAdminConfirmRescheduleMutation,
  useAdminPreviewRescheduleMutation,
  useAdminRecoverRescheduleMutation,
} from "../../../hooks/chef-events"
import type { AdminReschedulePreview, AdminRevisedChefEventDTO } from "../../../sdk/admin-chef-events"

const arrival = ({ instant, timezone }: AdminReschedulePreview["current"]) =>
  DateTime.fromISO(instant, { zone: timezone }).toFormat("cccc, LLLL d, yyyy 'at' h:mm a ZZZZ")

/**
 * Moves a pending request: choose an offered time, review it, confirm it (the template's schedule-edit panel, which
 * lived in its chat). When the answer to a confirmation is lost, the same preview is checked or sent again, which
 * cannot move the event twice.
 */
export const RescheduleModal = ({ chefEvent, onClose }: { chefEvent: AdminRevisedChefEventDTO; onClose: () => void }) => {
  const [date, setDate] = useState("")
  const [slotStart, setSlotStart] = useState<string>()
  const [reviewed, setReviewed] = useState<AdminReschedulePreview>()
  const [problem, setProblem] = useState<string>()
  const [unknown, setUnknown] = useState(false)
  const times = useAdminArrivalTimes(date, chefEvent.experience_type_id ?? "")
  const preview = useAdminPreviewRescheduleMutation(chefEvent.id)
  const confirm = useAdminConfirmRescheduleMutation(chefEvent.id)
  const recover = useAdminRecoverRescheduleMutation(chefEvent.id)
  const busy = preview.isPending || confirm.isPending || recover.isPending
  const slots = times.data?.slots ?? []

  const startOver = (message?: string) => {
    setReviewed(undefined)
    setSlotStart(undefined)
    setUnknown(false)
    setProblem(message)
  }
  const saved = () => {
    toast.success("Event Rescheduled", { description: "The request is still pending. No time is reserved and the guest was not emailed." })
    onClose()
  }
  const handlePreview = async () => {
    setProblem(undefined)
    try {
      setReviewed(await preview.mutateAsync({ date, slotStart: slotStart! }))
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? "The new time could not be checked. Nothing was changed. Try again.")
      times.refetch()
    }
  }
  const handleConfirm = async () => {
    setProblem(undefined)
    try {
      await confirm.mutateAsync(reviewed!.reference)
      saved()
    } catch (error) {
      const refusal = refusalOf(error)
      if (refusal) return startOver(refusal.message)
      setUnknown(true)
    }
  }
  const handleRecover = async () => {
    try {
      if ((await recover.mutateAsync(reviewed!.reference)).saved) return saved()
      setUnknown(false)
      setProblem("The change was not saved. You can confirm it again.")
    } catch (error) {
      const refusal = refusalOf(error)
      if (refusal) startOver(refusal.message)
    }
  }

  return (
    <FocusModal open onOpenChange={(open) => !open && !busy && onClose()}>
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title>Reschedule Event</FocusModal.Title>
        </FocusModal.Header>
        <FocusModal.Body className="overflow-y-auto p-6">
          <div className="mx-auto max-w-xl space-y-4">
            {!reviewed ? (
              <>
                <div>
                  <Label htmlFor="rescheduleDate">New Date *</Label>
                  <Input id="rescheduleDate" type="date" value={date} onChange={(e) => { setDate(e.target.value); setSlotStart(undefined); setProblem(undefined) }} />
                </div>
                <div aria-live="polite" data-testid="reschedule-times">
                  {!date ? (
                    <Text size="small" className="text-ui-fg-subtle">Select a date to see the available arrival times.</Text>
                  ) : times.isError ? (
                    <Text size="small" className="text-ui-fg-error">{times.error.message}</Text>
                  ) : !times.data ? (
                    <Text size="small" className="text-ui-fg-subtle">Checking arrival times...</Text>
                  ) : slots.length === 0 ? (
                    <Text size="small" className="text-ui-fg-subtle">No arrival times are available on this date.</Text>
                  ) : (
                    <div className="space-y-2">
                      <Text size="small" className="text-ui-fg-subtle">Available arrival times ({times.data.timezone})</Text>
                      <div className="flex flex-wrap gap-2">
                        {slots.map((slot) => (
                          <Button key={slot.start} type="button" size="small" variant={slot.start === slotStart ? "primary" : "secondary"} aria-pressed={slot.start === slotStart} onClick={() => setSlotStart(slot.start)}>
                            {slot.label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-2" data-testid="reschedule-review">
                <p><strong>From:</strong> {arrival(reviewed.current)}</p>
                <p><strong>To:</strong> {arrival(reviewed.proposed)}</p>
                <Text size="small" className="text-ui-fg-subtle">
                  The request stays pending at the same price. No time is reserved and the guest is not emailed.
                </Text>
              </div>
            )}
            {problem && <p role="alert" className="text-ui-fg-error text-sm">{problem}</p>}
            {unknown && (
              <p role="alert" className="text-ui-fg-error text-sm">
                The answer was lost, so the event may or may not have moved. Check before doing anything else.
              </p>
            )}
            <div className="flex justify-end space-x-2">
              {reviewed ? (
                <>
                  <Button variant="secondary" disabled={busy || unknown} onClick={() => startOver()}>Back</Button>
                  {unknown ? (
                    <Button onClick={handleRecover} isLoading={busy} disabled={busy}>Check Result</Button>
                  ) : (
                    <Button onClick={handleConfirm} isLoading={busy} disabled={busy}>Confirm New Time</Button>
                  )}
                </>
              ) : (
                <>
                  <Button variant="secondary" disabled={busy} onClick={onClose}>Close</Button>
                  <Button onClick={handlePreview} isLoading={busy} disabled={busy || !slotStart}>Preview</Button>
                </>
              )}
            </div>
          </div>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>
  )
}
