/**
 * Busy time from the chef's connected Google Calendar (Phase 5.1), read through the connection module's public
 * service. Adapted from apps/medusa/src/lib/availability/google-busy.ts with three changes found in review:
 * - a lookup that stops part-way (a failed page, a timeout, a bad item) is `incomplete`, and still returns the
 *   conflicts already read: a later failure never discards a known conflict;
 * - only a *verified* copy of a request this app wrote is ignored: its sync map names the current connection, and
 *   the item's private properties match the app, request and connection version. A pending time span is never
 *   subtracted, so an unrelated personal event at the same time still blocks;
 * - it never throws for Google itself: the caller decides (advisory browsing, or a refusal before acceptance).
 *
 * Minimal reads only: recurring events expanded by Google (`singleEvents`), no summaries, descriptions, locations or
 * attendees requested, nothing logged but a reason code. With no connection nothing is requested at all.
 */
import { DateTime, IANAZone } from 'luxon';
import type GoogleCalendarConnectionModuleService from '../../modules/google-calendar-connection/service';
import type { GoogleCalendarConnection } from '../../modules/google-calendar-connection/service';
import type { GoogleAccess } from '../google/connection';
import type { Interval } from './slots';

export class GoogleAvailabilityError extends Error {
  constructor(public readonly code: 'google_not_connected' | 'google_connection_unavailable') {
    super(code === 'google_not_connected'
      ? 'The Google Calendar connection changed during this lookup. Refresh availability to use the current connection settings.'
      : 'Reconnect or resolve the Google Calendar sync error in Availability settings.');
    this.name = 'GoogleAvailabilityError';
  }
}

export type IncompleteReason =
  | 'connection_needs_attention'
  | 'token_unavailable'
  | 'mirror_lookup_failed'
  | 'access_denied'
  | 'provider_error'
  | 'timeout'
  | 'invalid_response'
  | 'page_limit';

export type GoogleRead =
  /** Nothing was read: no connection. */
  | { state: 'off' }
  | { state: 'complete'; connection: GoogleCalendarConnection; busy: Interval[] }
  /** Some or none of the calendar was read. `busy` holds the conflicts that were read before it stopped. */
  | { state: 'incomplete'; connection: GoogleCalendarConnection; busy: Interval[]; reason: IncompleteReason };

export const GOOGLE_EVENTS_API = 'https://www.googleapis.com/calendar/v3/calendars';
/** Below the storefront's proxy timeout, including every page. */
export const GOOGLE_DEADLINE_MS = 8000;
const PAGE_TIMEOUT_MS = 5000;
const PAGE_SIZE = 250;
const MAX_PAGES = 20;
const FIELDS = 'items(id,status,transparency,eventType,start,end,extendedProperties/private),nextPageToken,timeZone';

type GoogleTime = { dateTime?: string; date?: string; timeZone?: string };
type GoogleEvent = {
  id?: unknown;
  status?: string;
  transparency?: string;
  eventType?: string;
  start?: GoogleTime;
  end?: GoogleTime;
  extendedProperties?: { private?: Record<string, string> };
};

/** Never interpret a Google wall clock in the Worker's default zone. */
function instant(value: GoogleTime | undefined, calendarZone: string) {
  if (!value) return null;
  const { dateTime, date, timeZone } = value;
  if (dateTime === undefined) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    return DateTime.fromISO(date, { zone: calendarZone });
  }
  if (date !== undefined || typeof dateTime !== 'string') return null;
  // Luxon also accepts non-RFC3339 values such as 24:00 or +37:67. Do not normalize them into a free slot.
  const match = /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d+)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/i.exec(dateTime);
  if (!match) return null;
  // An explicit offset disambiguates even the repeated hour at the end of daylight saving.
  if (match[2]) return DateTime.fromISO(dateTime, { setZone: true });
  if (typeof timeZone !== 'string' || !IANAZone.isValidZone(timeZone)) return null;
  const local = DateTime.fromISO(dateTime, { zone: timeZone });
  // Luxon shifts nonexistent times forward and otherwise chooses one side of a fold.
  if (!local.isValid || local.toISO({ includeOffset: false }).slice(0, 19) !== match[1].toUpperCase()
      || local.getPossibleOffsets().length !== 1) return null;
  return local;
}

/**
 * The busy intervals overlapping [start, end) in the chef's calendar. `requests` are the requests whose verified
 * copies may be ignored: pending requests (they hold no time) and the request under review.
 */
export async function readGoogleBusy(
  service: GoogleCalendarConnectionModuleService,
  range: { start: string; end: string },
  requests: Set<string>,
  access: GoogleAccess,
  deadlineMs = GOOGLE_DEADLINE_MS,
): Promise<GoogleRead> {
  const connection = await service.getPrimaryConnection();
  if (!connection) return { state: 'off' };
  const busy: Interval[] = [];
  const stop = (reason: IncompleteReason): GoogleRead => ({ state: 'incomplete', connection, busy, reason });
  if (connection.status !== 'active') return stop('connection_needs_attention');
  const deadline = Date.now() + deadlineMs;

  let token: string;
  const copies = new Map<string, string>();
  try {
    token = await access.token(connection, deadlineMs);
  } catch {
    return stop('token_unavailable');
  }
  try {
    // Reconnecting may reuse the connection ID. An unversioned or stale map proves nothing.
    if (requests.size && connection.version) {
      const maps = await service.listGoogleCalendarSyncMaps(
        { connectionId: connection.id, connectionVersion: connection.version, chefEventId: [...requests] },
        { take: requests.size },
      );
      for (const map of maps) {
        if (map.connectionId === connection.id && map.connectionVersion === connection.version && requests.has(map.chefEventId))
          copies.set(map.googleEventId, map.chefEventId);
      }
    }
  } catch {
    return stop('mirror_lookup_failed');
  }

  const seen = new Set<string>();
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const left = deadline - Date.now();
    if (left <= 0) return stop('timeout');
    const url = new URL(`${GOOGLE_EVENTS_API}/${encodeURIComponent(connection.calendarId || 'primary')}/events`);
    url.searchParams.set('timeMin', range.start);
    url.searchParams.set('timeMax', range.end);
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('maxResults', String(PAGE_SIZE));
    url.searchParams.set('fields', FIELDS);
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    let body: { items?: unknown; timeZone?: unknown; nextPageToken?: unknown };
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(Math.min(PAGE_TIMEOUT_MS, left)),
      });
      if (response.status === 401) await access.refused(connection, token).catch(() => {});
      if (response.status === 401 || response.status === 403) return stop('access_denied');
      if (!response.ok) return stop('provider_error');
      body = await response.json();
    } catch (error) {
      return stop((error as Error)?.name === 'TimeoutError' || (error as Error)?.name === 'AbortError' ? 'timeout' : 'provider_error');
    }
    if (!body || !Array.isArray(body.items) || typeof body.timeZone !== 'string' || !IANAZone.isValidZone(body.timeZone))
      return stop('invalid_response');
    for (const item of body.items as GoogleEvent[]) {
      if (!item || typeof item.id !== 'string' || !item.id) return stop('invalid_response');
      if (item.status === 'cancelled' || item.transparency === 'transparent' || item.eventType === 'workingLocation') continue;
      const own = item.extendedProperties?.private;
      const request = copies.get(item.id);
      if (request && own?.app === 'private-chef-template' && own.chefEventId === request
          && own.connectionId === connection.id && own.connectionVersion === connection.version) continue;
      const from = instant(item.start, body.timeZone);
      const to = instant(item.end, body.timeZone);
      if (!from?.isValid || !to?.isValid || to <= from) return stop('invalid_response');
      busy.push({ start: from.toUTC().toISO()!, end: to.toUTC().toISO()! });
    }
    if (body.nextPageToken === undefined) return { state: 'complete', connection, busy };
    if (typeof body.nextPageToken !== 'string' || !body.nextPageToken || seen.has(body.nextPageToken)) return stop('invalid_response');
    seen.add(body.nextPageToken);
    pageToken = body.nextPageToken;
  }
  return stop('page_limit');
}
