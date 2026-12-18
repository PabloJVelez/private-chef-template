/**
 * PILOT STUB of apps/medusa/src/lib/availability/google-busy.ts: same exports, no Google API or token code.
 * Only reached for `google_mode: "required"` with a connection, which the stub module never reports.
 */
import type GoogleCalendarConnectionModuleService from '../../modules/google-calendar-connection/service';
import type { Interval } from './slots';

export class GoogleAvailabilityError extends Error {
  constructor(public readonly code: 'google_not_connected' | 'google_connection_unavailable') {
    super(code === 'google_not_connected'
      ? 'The Google Calendar connection changed during this lookup. Refresh availability to use the current connection settings.'
      : 'Reconnect or resolve the Google Calendar sync error in Availability settings.');
    this.name = 'GoogleAvailabilityError';
  }
}

export async function googleBusy(
  _service: GoogleCalendarConnectionModuleService,
  _start: string,
  _end: string,
  _ignoredPendingMirrorIds: Set<string>,
): Promise<Interval[]> {
  throw new GoogleAvailabilityError('google_not_connected');
}
