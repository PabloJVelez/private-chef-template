import type { ReactNode } from "react"
import { Input, Label, Switch, Tabs, Textarea } from "@medusajs/ui"
import type { AdminChefEventDTO } from "../../../sdk/admin-chef-events"
import { formDateAndTimeFromRequestedInstant } from "../../../../lib/chef-event-datetime-display"
import { rejectionEmailQueued } from "../../../../modules/chef-event/emails"
import { eventTypeOptions, locationTypeOptions, statusOptions } from "../schemas"

const labelOf = (options: Array<{ value: string; label: string }>, value: string) =>
  options.find((option) => option.value === value)?.label ?? value

/** Dollars, as requests are stored. No price is "to be confirmed", never $0. */
const dollars = (amount: unknown) => {
  const value = Number(amount)
  return value > 0 ? value.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "To be confirmed"
}

const Field = ({ id, label, value, rows }: { id: string; label: string; value: unknown; rows?: number }) => {
  const text = value === null || value === undefined ? "" : String(value)
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {rows ? <Textarea id={id} rows={rows} value={text} readOnly /> : <Input id={id} value={text} readOnly />}
    </div>
  )
}

/** Shown as recorded: charges are collected with payments, which are not part of chef-core yet. */
export const AdditionalCharges = ({ chefEvent }: { chefEvent: AdminChefEventDTO }) => {
  const charges = chefEvent.additionalCharges ?? []
  return (
    <div className="pt-4 border-t space-y-4">
      <Label>Additional Charges</Label>
      {charges.length === 0 ? (
        <p className="text-ui-fg-subtle text-sm">No additional charges configured.</p>
      ) : (
        charges.map((charge) => (
          <div key={charge.id} className="rounded-md border p-3 grid grid-cols-3 gap-3">
            <Field id={`${charge.id}-name`} label="Charge name" value={charge.name} />
            <Field id={`${charge.id}-amount`} label="Amount ($)" value={(charge.amount / 100).toFixed(2)} />
            <Field id={`${charge.id}-status`} label="Status" value={charge.status} />
          </div>
        ))
      )}
    </div>
  )
}

/** Why a cancelled request ended, and what the guest was sent about it. */
const Ending = ({ chefEvent }: { chefEvent: AdminChefEventDTO }) => {
  if (chefEvent.status !== "cancelled") return null
  if (chefEvent.acceptedAt || chefEvent.acceptanceExecution)
    return <p className="text-sm">No cancellation email was sent. Contact the guest directly.</p>
  if (!chefEvent.rejectionReason) return <p className="text-sm">This request was cancelled. The guest was not emailed.</p>
  return (
    <div className="space-y-4">
      <Field id="rejectionReason" label="Rejection Reason" value={chefEvent.rejectionReason} rows={3} />
      <p className="text-sm text-ui-fg-subtle">
        {rejectionEmailQueued(chefEvent)
          ? "An email with this reason was queued for the guest. This does not show whether it arrived."
          : "The guest was not emailed: email was off when the event was rejected."}
      </p>
      {chefEvent.chefNotes && <Field id="chefNotes" label="Chef Notes (private)" value={chefEvent.chefNotes} rows={3} />}
    </div>
  )
}

interface ChefEventDetailsProps {
  chefEvent: AdminChefEventDTO
  marketingTabExtra: ReactNode
  menuTabExtra: ReactNode
}

/**
 * The template's event form (chef-event-form.tsx: the same tabs, fields and order) showing a request that can no longer
 * be changed here, with nothing to submit. The experience is the name recorded on the request, not today's catalog name.
 */
export const ChefEventDetails = ({ chefEvent, marketingTabExtra, menuTabExtra }: ChefEventDetailsProps) => {
  const { requestedDate, requestedTime } = formDateAndTimeFromRequestedInstant(chefEvent)
  return (
    <div className="space-y-6">
      <p className="text-sm text-ui-fg-subtle">
        Only a pending request can be changed. Times are in the event's time zone ({chefEvent.timeZone}).
      </p>
      <Ending chefEvent={chefEvent} />
      <Tabs defaultValue="general">
        <Tabs.List className="border-b">
          <Tabs.Trigger value="general">General Info</Tabs.Trigger>
          <Tabs.Trigger value="contact">Contact</Tabs.Trigger>
          <Tabs.Trigger value="location">Location</Tabs.Trigger>
          <Tabs.Trigger value="details">Details</Tabs.Trigger>
          <Tabs.Trigger value="marketing">Marketing Details</Tabs.Trigger>
          <Tabs.Trigger value="menu">Selected Menu</Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="general" className="space-y-4 pt-6">
          <div className="grid grid-cols-2 gap-4">
            <Field id="requestedDate" label="Event Date" value={requestedDate} />
            <Field id="requestedTime" label="Event Time" value={requestedTime || chefEvent.requestedTime} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field id="partySize" label="Party Size" value={chefEvent.partySize} />
            <Field id="eventType" label="Experience / Event Type" value={labelOf(eventTypeOptions, chefEvent.eventType)} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field id="estimatedDuration" label="Duration (minutes)" value={chefEvent.estimatedDuration} />
          </div>
        </Tabs.Content>

        <Tabs.Content value="contact" className="space-y-4 pt-6">
          <div className="grid grid-cols-2 gap-4">
            <Field id="firstName" label="First Name" value={chefEvent.firstName} />
            <Field id="lastName" label="Last Name" value={chefEvent.lastName} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field id="email" label="Email" value={chefEvent.email} />
            <Field id="phone" label="Phone" value={chefEvent.phone} />
          </div>
        </Tabs.Content>

        <Tabs.Content value="location" className="space-y-4 pt-6">
          <Field id="locationType" label="Location Type" value={labelOf(locationTypeOptions, chefEvent.locationType)} />
          <Field id="locationAddress" label="Address" value={chefEvent.locationAddress} rows={3} />
        </Tabs.Content>

        <Tabs.Content value="details" className="space-y-4 pt-6">
          <Field id="notes" label="Notes" value={chefEvent.notes} rows={3} />
          <Field id="specialRequirements" label="Special Requirements" value={chefEvent.specialRequirements} rows={3} />
          <div className="grid grid-cols-2 gap-4">
            <Field id="totalPrice" label="Total Price ($)" value={dollars(chefEvent.totalPrice)} />
            <div className="flex items-center space-x-2">
              <Switch id="depositPaid" checked={Boolean(chefEvent.depositPaid)} disabled />
              <Label htmlFor="depositPaid">Deposit Paid</Label>
            </div>
          </div>
          <Field id="status" label="Status" value={labelOf(statusOptions, chefEvent.status)} />
          <AdditionalCharges chefEvent={chefEvent} />
        </Tabs.Content>

        <Tabs.Content value="marketing" className="space-y-4 pt-6">{marketingTabExtra}</Tabs.Content>
        <Tabs.Content value="menu" className="space-y-4 pt-6">{menuTabExtra}</Tabs.Content>
      </Tabs>
    </div>
  )
}
