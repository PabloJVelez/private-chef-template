import { useState, type ReactNode } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { Button, Input, Label, Select, Switch, Tabs, Text, Textarea } from "@medusajs/ui"
import { chefEventSchema, getDefaultChefEventValues, locationTypeOptions, type ChefEventFormValues } from "../schemas"
import { useAdminArrivalTimes } from "../../../hooks/availability"
import { useAdminListExperienceTypes } from "../../../hooks/experience-types"
import { useAdminListMenuPricing, useAdminListMenus } from "../../../hooks/menus"
import type { AdminCreateChefEventDTO } from "../../../sdk/admin-chef-events"

const TAB_FIELDS: Record<string, (keyof ChefEventFormValues)[]> = {
  general: ["requestedDate", "requestedTime", "partySize", "experience_type_id", "templateProductId"],
  contact: ["firstName", "lastName", "email", "phone"],
  location: ["locationType", "locationAddress"],
  details: ["notes", "specialRequirements", "depositPaid"],
}

const FieldError = ({ children }: { children?: ReactNode }) =>
  children ? <p role="alert" className="text-ui-fg-error text-sm mt-1">{children}</p> : null

interface ChefEventFormProps {
  onSubmit: (data: AdminCreateChefEventDTO) => Promise<void>
  isLoading?: boolean
  onCancel: () => void
}

/**
 * The template's event form (chef-event-form.tsx: the same tabs, fields and order) for a new pending request. What the
 * server decides is shown and not entered: the price and the duration come from the menu and the experience, and the
 * time has to be one the storefront offers too.
 */
export const ChefEventForm = ({ onSubmit, isLoading = false, onCancel }: ChefEventFormProps) => {
  const [tab, setTab] = useState("general")
  // One key per opened form, so a second click or a retry after a lost response cannot record the request twice
  const [submissionKey] = useState(() => crypto.randomUUID())
  const { register, handleSubmit, watch, setValue, formState: { errors } } = useForm<ChefEventFormValues>({
    resolver: zodResolver(chefEventSchema),
    defaultValues: getDefaultChefEventValues(),
  })
  const values = watch()

  const menusQuery = useAdminListMenus({ limit: 100, status: "active" })
  const menus = menusQuery.data?.menus ?? []
  const experiencesQuery = useAdminListExperienceTypes({ limit: 100 })
  const experiences = (experiencesQuery.data?.experience_types ?? []).filter((e) => e.is_active !== false)
  const experience = experiences.find((e) => e.id === values.experience_type_id)

  const times = useAdminArrivalTimes(values.requestedDate, values.experience_type_id)
  const slots = times.data?.slots ?? []
  // The chosen instant tells apart the two 1:30 AMs of the night the clocks go back
  const [slotStart, setSlotStart] = useState<string>()
  const matching = slots.filter((slot) => slot.time === values.requestedTime)
  const chosen = matching.find((slot) => slot.start === slotStart) ?? (matching.length === 1 ? matching[0] : undefined)

  const pricing = useAdminListMenuPricing(values.templateProductId)
  const cents = pricing.data?.prices.find((p) => p.experience_type_id === values.experience_type_id)?.price_per_person ?? 0
  const total = !values.templateProductId || !experience
    ? "Select a menu and an experience"
    : pricing.isError
      ? "The price could not be loaded"
      : !pricing.data
        ? "Loading..."
        : cents > 0
          ? ((cents * (values.partySize || 0)) / 100).toFixed(2)
          : pricing.data.allow_tbd_pricing
            ? "To be confirmed"
            : "This menu does not offer this experience"

  const set = (name: "experience_type_id" | "templateProductId" | "requestedTime", value: string) =>
    setValue(name, value, { shouldDirty: true, shouldValidate: true })

  const submit = handleSubmit(
    (data) => onSubmit({ ...data, slotStart: chosen?.start, submission_key: submissionKey }),
    // An error on a tab that is not open would look like a button that does nothing
    (invalid) => {
      const first = Object.keys(TAB_FIELDS).find((name) => TAB_FIELDS[name]!.some((field) => invalid[field]))
      if (first) setTab(first)
    },
  )

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      <p className="text-sm text-ui-fg-subtle">
        Choose a catalog experience and an available chef arrival time. The request is saved as Pending and does not
        reserve the time.
      </p>
      <Tabs value={tab} onValueChange={setTab}>
        <Tabs.List className="border-b">
          <Tabs.Trigger value="general">General Info</Tabs.Trigger>
          <Tabs.Trigger value="contact">Contact</Tabs.Trigger>
          <Tabs.Trigger value="location">Location</Tabs.Trigger>
          <Tabs.Trigger value="details">Details</Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="general" className="space-y-4 pt-6">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="requestedDate">Event Date *</Label>
              <Input id="requestedDate" type="date" {...register("requestedDate")} />
              <FieldError>{errors.requestedDate?.message}</FieldError>
            </div>
            <div>
              <Label htmlFor="requestedTime">Event Time *</Label>
              <Input id="requestedTime" type="time" {...register("requestedTime")} />
              <FieldError>{errors.requestedTime?.message}</FieldError>
            </div>
          </div>

          <div aria-live="polite" data-testid="arrival-times">
            {!values.requestedDate || !values.experience_type_id ? (
              <Text size="small" className="text-ui-fg-subtle">Select a date and an experience to see the available arrival times.</Text>
            ) : times.isError ? (
              <Text size="small" className="text-ui-fg-error">
                {times.error.message}{" "}
                <button type="button" className="underline" onClick={() => times.refetch()}>Retry</button>
              </Text>
            ) : !times.data ? (
              <Text size="small" className="text-ui-fg-subtle">Checking arrival times...</Text>
            ) : slots.length === 0 ? (
              <Text size="small" className="text-ui-fg-subtle">No arrival times are available on this date.</Text>
            ) : (
              <div className="space-y-2">
                <Text size="small" className="text-ui-fg-subtle">Available arrival times ({times.data.timezone})</Text>
                <div className="flex flex-wrap gap-2">
                  {slots.map((slot) => (
                    <Button
                      key={slot.start}
                      type="button"
                      size="small"
                      variant={slot.start === chosen?.start ? "primary" : "secondary"}
                      aria-pressed={slot.start === chosen?.start}
                      onClick={() => {
                        setSlotStart(slot.start)
                        set("requestedTime", slot.time)
                      }}
                    >
                      {slot.label}
                    </Button>
                  ))}
                </div>
                {values.requestedTime && !chosen && (
                  <Text size="small" className="text-ui-fg-error">
                    {matching.length > 1 ? "This time happens twice on this date. Choose one above." : "This time is not available. Choose one above."}
                  </Text>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="partySize">Party Size *</Label>
              <Input id="partySize" type="number" min="1" max="50" {...register("partySize", { valueAsNumber: true })} />
              <FieldError>{errors.partySize?.message}</FieldError>
            </div>
            <div>
              <Label htmlFor="experience-event-type">Experience / Event Type *</Label>
              <Select value={values.experience_type_id} onValueChange={(value) => set("experience_type_id", value)}>
                <Select.Trigger id="experience-event-type">
                  <Select.Value placeholder={experiencesQuery.isLoading ? "Loading experiences..." : "Select experience"} />
                </Select.Trigger>
                <Select.Content>
                  {experiences.map((e) => (
                    <Select.Item key={e.id} value={e.id}>{e.name}</Select.Item>
                  ))}
                </Select.Content>
              </Select>
              <FieldError>{experiencesQuery.isError ? "Error loading experiences" : errors.experience_type_id?.message}</FieldError>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="templateProductId">Initially Selected Menu *</Label>
              <Select value={values.templateProductId} onValueChange={(value) => set("templateProductId", value)}>
                <Select.Trigger id="templateProductId">
                  <Select.Value placeholder={menusQuery.isLoading ? "Loading menus..." : "Select menu template"} />
                </Select.Trigger>
                <Select.Content>
                  {menus.map((menu) => (
                    <Select.Item key={menu.id} value={menu.id}>{menu.name}</Select.Item>
                  ))}
                </Select.Content>
              </Select>
              <FieldError>{menusQuery.isError ? "Error loading menus" : errors.templateProductId?.message}</FieldError>
            </div>
            <div>
              <Label htmlFor="estimatedDuration">Duration (minutes)</Label>
              <Input id="estimatedDuration" readOnly value={experience?.duration_minutes ?? ""} placeholder="Set by the experience" />
            </div>
          </div>
        </Tabs.Content>

        <Tabs.Content value="contact" className="space-y-4 pt-6">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="firstName">First Name *</Label>
              <Input id="firstName" {...register("firstName")} />
              <FieldError>{errors.firstName?.message}</FieldError>
            </div>
            <div>
              <Label htmlFor="lastName">Last Name *</Label>
              <Input id="lastName" {...register("lastName")} />
              <FieldError>{errors.lastName?.message}</FieldError>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="email">Email *</Label>
              <Input id="email" type="email" {...register("email")} />
              <FieldError>{errors.email?.message}</FieldError>
            </div>
            <div>
              <Label htmlFor="phone">Phone</Label>
              <Input id="phone" type="tel" {...register("phone")} />
              <FieldError>{errors.phone?.message}</FieldError>
            </div>
          </div>
        </Tabs.Content>

        <Tabs.Content value="location" className="space-y-4 pt-6">
          <div>
            <Label htmlFor="locationType">Location Type *</Label>
            <Select
              value={values.locationType}
              onValueChange={(value) => setValue("locationType", value as ChefEventFormValues["locationType"])}
            >
              <Select.Trigger id="locationType">
                <Select.Value placeholder="Select location type" />
              </Select.Trigger>
              <Select.Content>
                {locationTypeOptions.map((option) => (
                  <Select.Item key={option.value} value={option.value}>{option.label}</Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
          <div>
            <Label htmlFor="locationAddress">Address *</Label>
            <Textarea id="locationAddress" {...register("locationAddress")} rows={3} />
            <FieldError>{errors.locationAddress?.message}</FieldError>
          </div>
        </Tabs.Content>

        <Tabs.Content value="details" className="space-y-4 pt-6">
          <div>
            <Label htmlFor="notes">Notes</Label>
            <Textarea id="notes" {...register("notes")} rows={3} />
          </div>
          <div>
            <Label htmlFor="specialRequirements">Special Requirements</Label>
            <Textarea id="specialRequirements" {...register("specialRequirements")} rows={3} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="totalPrice">Total Price ($)</Label>
              <Input id="totalPrice" readOnly value={total} />
            </div>
            <div className="flex items-center space-x-2">
              <Switch id="depositPaid" checked={values.depositPaid} onCheckedChange={(checked) => setValue("depositPaid", checked)} />
              <Label htmlFor="depositPaid">Deposit Paid</Label>
            </div>
          </div>
        </Tabs.Content>
      </Tabs>

      <div className="flex justify-end space-x-2 pt-6 border-t">
        <Button type="button" variant="secondary" onClick={onCancel} disabled={isLoading}>Cancel</Button>
        <Button type="submit" isLoading={isLoading} disabled={isLoading}>Create Event</Button>
      </div>
    </form>
  )
}
