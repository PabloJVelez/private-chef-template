/**
 * Read-only list of chef-event requests for the two-chef pilot. Plain links, no react-router-dom import: a
 * plugin's own copy of it would not share the dashboard's router (seen with dashboard 2.23.1). No accept, reject, edit, receipt or menu actions:
 * those are deferred and their routes are not registered. Calls the same-origin Admin API with the dashboard session.
 */
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Badge, Container, Heading, Table, Text } from "@medusajs/ui"
import { useEffect, useState } from "react"

type ChefEvent = {
  id: string
  status: string
  requestedDate: string
  timeZone?: string | null
  partySize: number
  eventType: string
  firstName: string
  lastName: string
  totalPrice: number | string
}

const formatWhen = (iso: string, timeZone?: string | null) =>
  new Date(iso).toLocaleString("en-US", { timeZone: timeZone ?? undefined, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })

const ChefEventsPage = () => {
  const [events, setEvents] = useState<ChefEvent[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetch("/admin/chef-events?limit=100", { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Requests could not be loaded (HTTP ${res.status})`)
        return res.json()
      })
      .then((body) => live && setEvents(body.chefEvents ?? []))
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)))
    return () => {
      live = false
    }
  }, [])

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h1">Chef requests</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Pending requests reserve no time. Read-only in this pilot.
        </Text>
      </div>
      <div className="px-6 py-4" data-testid="chef-events">
        {error && <Text className="text-ui-fg-error">{error}</Text>}
        {!error && events === null && <Text>Loading…</Text>}
        {events && events.length === 0 && <Text>No requests yet.</Text>}
        {events && events.length > 0 && (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Requested for</Table.HeaderCell>
                <Table.HeaderCell>Guest</Table.HeaderCell>
                <Table.HeaderCell>Experience</Table.HeaderCell>
                <Table.HeaderCell>Party</Table.HeaderCell>
                <Table.HeaderCell>Total</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {events.map((event) => (
                <Table.Row key={event.id}>
                  <Table.Cell>
                    <a href={`/app/chef-events/${event.id}`}>{formatWhen(event.requestedDate, event.timeZone)}</a>
                  </Table.Cell>
                  <Table.Cell>
                    {event.firstName} {event.lastName}
                  </Table.Cell>
                  <Table.Cell>{event.eventType}</Table.Cell>
                  <Table.Cell>{event.partySize}</Table.Cell>
                  <Table.Cell>{Number(event.totalPrice) > 0 ? `$${Number(event.totalPrice).toFixed(2)}` : "Price to agree"}</Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={event.status === "pending" ? "orange" : "grey"}>
                      {event.status}
                    </Badge>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
      </div>
    </Container>
  )
}

export const config = defineRouteConfig({ label: "Chef requests" })

export default ChefEventsPage
