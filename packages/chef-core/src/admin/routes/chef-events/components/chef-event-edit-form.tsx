import { useEffect, useLayoutEffect, useState, type ReactNode } from "react"
import { useForm } from "react-hook-form"
import { Button, Input, Label, Select, Switch, Tabs, Text, Textarea, toast } from "@medusajs/ui"
import { eventChanges, type EventChanges } from "../../../../lib/chef-event-changes"
import { formDateAndTimeFromRequestedInstant } from "../../../../lib/chef-event-datetime-display"
import { partySizeLimits } from "../../../../lib/party-size"
import { refusalOf, useAdminUpdateChefEventMutation } from "../../../hooks/chef-events"
import { useAdminListExperienceTypes } from "../../../hooks/experience-types"
import { useAdminListMenus } from "../../../hooks/menus"
import type { AdminRevisedChefEventDTO } from "../../../sdk/admin-chef-events"
import { eventTypeOptions, locationTypeOptions } from "../schemas"
import { AdditionalCharges } from "./chef-event-details"
import { RescheduleModal } from "./reschedule-modal"

/** The form's own values: what an input holds. */
const valuesOf = (event: AdminRevisedChefEventDTO) => ({
  partySize: String(event.partySize),
  experience_type_id: event.experience_type_id ?? "",
  templateProductId: event.templateProductId ?? "",
  locationType: event.locationType,
  locationAddress: event.locationAddress ?? "",
  firstName: event.firstName ?? "",
  lastName: event.lastName ?? "",
  email: event.email ?? "",
  phone: event.phone ?? "",
  notes: event.notes ?? "",
  specialRequirements: event.specialRequirements ?? "",
  depositPaid: Boolean(event.depositPaid),
  // no price is "to be confirmed", never $0
  totalPrice: Number(event.totalPrice) > 0 ? String(Number(event.totalPrice)) : "",
})
type Values = ReturnType<typeof valuesOf>
type Name = keyof Values

const TAB_FIELDS: Record<string, Name[]> = {
  general: ["partySize", "experience_type_id", "templateProductId"],
  contact: ["firstName", "lastName", "email", "phone"],
  location: ["locationType", "locationAddress"],
  details: ["notes", "specialRequirements", "totalPrice", "depositPaid"],
}

const differing = (from: Values, to: Values) => (Object.keys(from) as Name[]).filter((name) => from[name] !== to[name])

interface ChefEventEditFormProps {
  onEndBlockedChange: (blocked: boolean) => void
  chefEvent: AdminRevisedChefEventDTO
  marketingTabExtra: ReactNode
  menuTabExtra: ReactNode
}

/**
 * The template's event form for a pending request. Only the fields the chef changed are sent, so an old request keeps
 * every other value as it is, its price above all. The date and time change through Reschedule, which checks them.
 *
 * The draft belongs to the revision it was started from. When the event changes elsewhere the draft stays on screen,
 * cannot be saved over the newer version, and is dropped only when the chef loads that version.
 */
export const ChefEventEditForm = ({ chefEvent, onEndBlockedChange, marketingTabExtra, menuTabExtra }: ChefEventEditFormProps) => {
  const [tab, setTab] = useState("general")
  const [rescheduling, setRescheduling] = useState(false)
  const [base, setBase] = useState(chefEvent)
  const update = useAdminUpdateChefEventMutation(chefEvent.id)
  const { register, watch, setValue, reset, setError, clearErrors, formState: { errors } } = useForm<Values>({ defaultValues: valuesOf(chefEvent) })
  const values = { ...valuesOf(base), ...watch() }
  const changed = differing(valuesOf(base), values)
  const dirty = changed.length > 0
  const stale = chefEvent.revision !== base.revision
  // Reject and Cancel are in the page header. Neither may silently drop a draft
  // or use a different recipient while a save is still in progress.
  const blocked = dirty || stale || update.isPending
  useLayoutEffect(() => onEndBlockedChange(blocked), [blocked, onEndBlockedChange])

  const load = (event: AdminRevisedChefEventDTO) => {
    setBase(event)
    reset(valuesOf(event))
  }
  useEffect(() => {
    if (!stale) return
    // Nothing typed, or the newer version already holds everything typed (a save whose answer was lost)
    const latest = valuesOf(chefEvent)
    if (changed.every((name) => latest[name] === values[name])) load(chefEvent)
  }, [chefEvent.revision, dirty])

  const menusQuery = useAdminListMenus({ limit: 100 })
  const menus = (menusQuery.data?.menus ?? []).filter((m) => m.status === "active" || m.id === base.templateProductId)
  const experiencesQuery = useAdminListExperienceTypes({ limit: 100 })
  const experiences = (experiencesQuery.data?.experience_types ?? []).filter((e) => e.is_active !== false || e.id === base.experience_type_id)
  const experience = experiences.find((e) => e.id === values.experience_type_id)
  const experienceChanged = values.experience_type_id !== (base.experience_type_id ?? "")
  const { message: guestLimits } = partySizeLimits(experience)
  const arrival = formDateAndTimeFromRequestedInstant(base)

  const set = (name: "experience_type_id" | "templateProductId" | "locationType", value: string) =>
    setValue(name, value as never, { shouldDirty: true })
  const error = (name: Name) =>
    errors[name]?.message ? <p role="alert" className="text-ui-fg-error text-sm mt-1">{errors[name]?.message}</p> : null

  const save = async (submit: React.FormEvent) => {
    submit.preventDefault()
    if (!dirty || stale || update.isPending) return
    clearErrors()
    const typed = Object.fromEntries(changed.map((name) => [name,
      name === "partySize" ? (values.partySize.trim() ? Number(values.partySize) : NaN)
      : name === "totalPrice" ? Number(values.totalPrice.trim() || 0)
      : values[name]]))
    const checked = eventChanges.safeParse(typed)
    if (!checked.success) {
      for (const issue of checked.error.issues) setError(issue.path[0] as Name, { message: issue.message })
      const first = Object.keys(TAB_FIELDS).find((name) => TAB_FIELDS[name]!.some((field) => checked.error.issues.some((i) => i.path[0] === field)))
      if (first) setTab(first)
      return
    }
    try {
      const { chefEvent: saved } = await update.mutateAsync({ expectedRevision: base.revision, changes: checked.data as EventChanges })
      load(saved)
      toast.success("Chef Event Updated", { description: "The changes were saved. The guest was not emailed." })
    } catch (err) {
      const refusal = refusalOf(err)
      toast.error(refusal ? "Update Failed" : "Save Not Confirmed", {
        description: refusal?.message ?? "The answer was lost. If your changes still show as unsaved, save again: they cannot be applied twice.",
        duration: 5000,
      })
    }
  }

  return (
    <form onSubmit={save} className="space-y-6" noValidate>
      <p className="text-sm text-ui-fg-subtle">
        Times are in the event's time zone ({base.timeZone}). A pending request does not reserve its time.
      </p>
      {stale && dirty && (
        <div role="alert" className="rounded-md border border-ui-border-strong bg-ui-bg-subtle p-3 flex items-center justify-between gap-4">
          <p className="text-sm">This event changed after you opened it. Your edits below are not saved and cannot replace the newer version.</p>
          <Button type="button" size="small" variant="secondary" className="shrink-0" onClick={() => load(chefEvent)}>Discard and Load Latest</Button>
        </div>
      )}
      <Tabs value={tab} onValueChange={setTab}>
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
            <div>
              <Label htmlFor="requestedDate">Event Date</Label>
              <Input id="requestedDate" readOnly value={arrival.requestedDate} />
            </div>
            <div>
              <Label htmlFor="requestedTime">Event Time</Label>
              <Input id="requestedTime" readOnly value={arrival.requestedTime || base.requestedTime} />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Button type="button" size="small" variant="secondary" disabled={blocked || !base.experience_type_id} onClick={() => setRescheduling(true)}>Reschedule</Button>
            {dirty ? <Text size="small" className="text-ui-fg-subtle">Save or discard your edits to reschedule.</Text>
              : !base.experience_type_id ? <Text size="small" className="text-ui-fg-subtle">This older request has no catalog experience, so its time cannot be checked.</Text> : null}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="partySize">Party Size *</Label>
              <Input id="partySize" type="number" {...register("partySize")} />
              {error("partySize")}
              {experience && <Text size="small" className="text-ui-fg-subtle">{guestLimits}</Text>}
            </div>
            <div>
              <Label htmlFor="experience-event-type">Experience / Event Type *</Label>
              <Select value={values.experience_type_id} onValueChange={(value) => value && set("experience_type_id", value)}>
                <Select.Trigger id="experience-event-type">
                  <Select.Value placeholder={eventTypeOptions.find((o) => o.value === base.eventType)?.label ?? base.eventType} />
                </Select.Trigger>
                <Select.Content>
                  {experiences.map((e) => <Select.Item key={e.id} value={e.id}>{e.name}</Select.Item>)}
                </Select.Content>
              </Select>
              {error("experience_type_id")}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="templateProductId">Initially Selected Menu *</Label>
              <Select value={values.templateProductId} disabled={Boolean(base.eventMenuId)} onValueChange={(value) => value && set("templateProductId", value)}>
                <Select.Trigger id="templateProductId">
                  <Select.Value placeholder={menusQuery.isLoading ? "Loading menus..." : "The requested menu is no longer available"} />
                </Select.Trigger>
                <Select.Content>
                  {menus.map((menu) => <Select.Item key={menu.id} value={menu.id}>{menu.name}</Select.Item>)}
                </Select.Content>
              </Select>
              {error("templateProductId")}
            </div>
            <div>
              <Label htmlFor="estimatedDuration">Duration (minutes)</Label>
              <Input id="estimatedDuration" readOnly value={(experienceChanged ? experience?.duration_minutes : base.estimatedDuration) ?? ""} />
            </div>
          </div>
        </Tabs.Content>

        <Tabs.Content value="contact" className="space-y-4 pt-6">
          <div className="grid grid-cols-2 gap-4">
            <div><Label htmlFor="firstName">First Name *</Label><Input id="firstName" {...register("firstName")} />{error("firstName")}</div>
            <div><Label htmlFor="lastName">Last Name *</Label><Input id="lastName" {...register("lastName")} />{error("lastName")}</div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div><Label htmlFor="email">Email *</Label><Input id="email" type="email" {...register("email")} />{error("email")}</div>
            <div><Label htmlFor="phone">Phone</Label><Input id="phone" type="tel" {...register("phone")} />{error("phone")}</div>
          </div>
        </Tabs.Content>

        <Tabs.Content value="location" className="space-y-4 pt-6">
          <div>
            <Label htmlFor="locationType">Location Type *</Label>
            <Select value={values.locationType} onValueChange={(value) => value && set("locationType", value)}>
              <Select.Trigger id="locationType"><Select.Value placeholder="Select location type" /></Select.Trigger>
              <Select.Content>
                {locationTypeOptions.map((o) => <Select.Item key={o.value} value={o.value}>{o.label}</Select.Item>)}
              </Select.Content>
            </Select>
          </div>
          <div><Label htmlFor="locationAddress">Address *</Label><Textarea id="locationAddress" rows={3} {...register("locationAddress")} />{error("locationAddress")}</div>
        </Tabs.Content>

        <Tabs.Content value="details" className="space-y-4 pt-6">
          <div><Label htmlFor="notes">Notes</Label><Textarea id="notes" rows={3} {...register("notes")} /></div>
          <div><Label htmlFor="specialRequirements">Special Requirements</Label><Textarea id="specialRequirements" rows={3} {...register("specialRequirements")} /></div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="totalPrice">Total Price ($)</Label>
              <Input id="totalPrice" inputMode="decimal" placeholder="To be confirmed" {...register("totalPrice")} />
              {error("totalPrice")}
              <Text size="small" className="text-ui-fg-subtle">Stays as it is unless you change it here, also when the guests, menu or experience change.</Text>
            </div>
            <div className="flex items-center space-x-2">
              <Switch id="depositPaid" checked={values.depositPaid} onCheckedChange={(checked) => setValue("depositPaid", checked, { shouldDirty: true })} />
              <div>
                <Label htmlFor="depositPaid">Deposit Paid</Label>
                <Text size="small" className="text-ui-fg-subtle">Records a deposit paid elsewhere. No payment is taken.</Text>
              </div>
            </div>
          </div>
          <AdditionalCharges chefEvent={base} />
        </Tabs.Content>

        <Tabs.Content value="marketing" className="space-y-4 pt-6">{marketingTabExtra}</Tabs.Content>
        <Tabs.Content value="menu" className="space-y-4 pt-6">{menuTabExtra}</Tabs.Content>
      </Tabs>

      {dirty && (
        <div className="flex items-center justify-end space-x-2 pt-6 border-t">
          {tab !== "details" && <div className="mr-auto text-sm text-ui-fg-subtle">Total: {values.totalPrice ? `$${values.totalPrice}` : "To be confirmed"}</div>}
          <Button type="button" variant="secondary" disabled={update.isPending} onClick={() => load(chefEvent)}>Discard Changes</Button>
          <Button type="submit" isLoading={update.isPending} disabled={update.isPending || stale}>Save Changes</Button>
        </div>
      )}
      {rescheduling && <RescheduleModal chefEvent={chefEvent} onClose={() => setRescheduling(false)} />}
    </form>
  )
}
