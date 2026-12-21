import { Badge, Container, Heading, Text } from '@medusajs/ui';
import { useAdminGoogleCalendarStatus } from '../../hooks/availability';

/**
 * Google Calendar in Settings > Availability (Phase 5.1). Shows whether arrival times and acceptance check the chef's
 * calendar. Connecting is not available yet: it needs the connection storage proposed for Phase 5.1.
 */
export default function GoogleCalendarPanel() {
  const { data, isError } = useAdminGoogleCalendarStatus();
  const state = isError ? 'unknown' : !data ? 'loading'
    : data.mode !== 'required' ? 'off'
    : !data.connection ? 'not_connected'
    : data.connection.status;
  const badge = {
    loading: ['grey', 'Checking'], unknown: ['grey', 'Unknown'], off: ['grey', 'Off'], not_connected: ['grey', 'Not connected'],
    active: ['green', 'Connected'], needs_attention: ['orange', 'Needs attention'],
  }[state] as ['grey' | 'green' | 'orange', string];
  return (
    <Container className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level="h2">Google Calendar</Heading>
        <Badge color={badge[0]}>{badge[1]}</Badge>
      </div>
      <Text size="small" className="text-ui-fg-subtle">
        {state === 'active'
          ? 'Busy events in your Google Calendar hide overlapping arrival times, including preparation, travel and cleanup. Accepting a request checks your calendar first.'
          : state === 'needs_attention'
          ? 'Google Calendar cannot be read right now. Arrival times use your working hours and bookings only, and accepting a request waits until your calendar can be checked.'
          : state === 'unknown'
          ? 'The Google Calendar status could not be loaded. Reload the page to try again.'
          : 'Google Calendar is not connected and cannot be connected yet. Arrival times use your working hours, notice rules and bookings only, so add personal appointments under Days off & special hours.'}
      </Text>
    </Container>
  );
}
