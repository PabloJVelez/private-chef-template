/**
 * Read-only detail of one chef-event request for the two-chef pilot. No actions.
 */
import { Badge, Container, Heading, Text } from "@medusajs/ui"
import { useEffect, useState } from "react"

const formatWhen = (iso: string, timeZone?: string | null) =>
  new Date(iso).toLocaleString("en-US", { timeZone: timeZone ?? undefined, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })

const Row = ({ label, value }: { label: string; value: string | number | null | undefined }) => (
  <div className="grid grid-cols-2 gap-4 py-2">
    <Text size="small" weight="plus">
      {label}
    </Text>
    <Text size="small">{value === null || value === undefined || value === "" ? "—" : String(value)}</Text>
  </div>
)

const ChefEventDetailPage = () => {
  // the request id from /app/chef-events/<id> (no react-router-dom: see ../page.tsx)
  const id = typeof window === "undefined" ? "" : decodeURIComponent(window.location.pathname.split("/").filter(Boolean).pop() ?? "")
  const [event, setEvent] = useState<Record<string, any> | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetch(`/admin/chef-events/${encodeURIComponent(id ?? "")}`, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? "Request not found" : `Request could not be loaded (HTTP ${res.status})`)
        return res.json()
      })
      .then((body) => live && setEvent(body.chefEvent))
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)))
    return () => {
      live = false
    }
  }, [id])

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h1">Chef request</Heading>
        {event && (
          <Badge size="2xsmall" color={event.status === "pending" ? "orange" : "grey"}>
            {event.status}
          </Badge>
        )}
      </div>
      <div className="px-6 py-4" data-testid="chef-event-detail">
        {error && <Text className="text-ui-fg-error">{error}</Text>}
        {!error && !event && <Text>Loading…</Text>}
        {event && (
          <>
            <Row label="Requested for" value={formatWhen(event.requestedDate, event.timeZone)} />
            <Row label="Experience" value={event.eventType} />
            <Row label="Party size" value={event.partySize} />
            <Row label="Total" value={Number(event.totalPrice) > 0 ? `$${Number(event.totalPrice).toFixed(2)}` : "Price to agree"} />
            <Row label="Guest" value={`${event.firstName} ${event.lastName}`} />
            <Row label="Email" value={event.email} />
            <Row label="Phone" value={event.phone} />
            <Row label="Location" value={event.locationType === "chef_location" ? "Chef's location" : event.locationAddress} />
            <Row label="Notes" value={event.notes} />
            <Text size="small" className="text-ui-fg-subtle pt-4">
              A pending request does not reserve time. Accepting requests is not available in this pilot.
            </Text>
          </>
        )}
        <div className="pt-4">
          <a href="/app/chef-events">Back to requests</a>
        </div>
      </div>
    </Container>
  )
}

export default ChefEventDetailPage
