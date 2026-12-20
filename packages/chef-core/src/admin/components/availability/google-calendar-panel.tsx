import { Badge, Container, Heading, Text } from '@medusajs/ui';

/**
 * The template's panel (apps/medusa/src/admin/components/availability/google-calendar-panel.tsx) for a store that has
 * no Google integration: chef-core's connection module is a stub, so there is nothing to connect, disconnect or check.
 */
export default function GoogleCalendarPanel() {
  return (
    <Container className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level="h2">Google Calendar</Heading>
        <Badge color="grey">Unavailable</Badge>
      </div>
      <Text size="small" className="text-ui-fg-subtle">
        Google Calendar is not connected and cannot be connected yet. Arrival times use your working hours, notice
        rules and bookings only, so add personal appointments under Days off &amp; special hours.
      </Text>
    </Container>
  );
}
