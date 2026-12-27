import { AvailabilityPolicyError } from './policy-error';
import type { MedusaContainer } from '@medusajs/framework/types';
import { MedusaError } from '@medusajs/framework/utils';
import { DateTime } from 'luxon';
import SchedulingModuleService from '../../modules/scheduling/service';
import { SCHEDULING_MODULE } from '../../modules/scheduling';
import AvailabilityModuleService from '../../modules/availability/service';
import ChefEventModuleService from '../../modules/chef-event/service';
import ExperienceTypeModuleService from '../../modules/experience-type/service';
import GoogleCalendarConnectionModuleService, { type GoogleCalendarConnection } from '../../modules/google-calendar-connection/service';
import { GOOGLE_CALENDAR_CONNECTION_MODULE } from '../../modules/google-calendar-connection';
import { EXPERIENCE_TYPE_MODULE } from '../../modules/experience-type';
import { CHEF_EVENT_MODULE } from '../../modules/chef-event';
import { advanceNoticeDays, availabilitySettingsSchema, calculateSlots, overlaps, type Interval } from './slots';
import { readGoogleBusy, type GoogleRead } from './google-busy';
import { googleAccess } from '../google/connection';

/**
 * How a check uses Google Calendar:
 * - `advisory` (browsing, new requests, rescheduling a pending request): add every conflict that was read; if the
 *   lookup is incomplete, keep internal bookings and the known conflicts, and offer the rest (the template's fallback);
 * - `skip`: read nothing. Used inside the acceptance lock, where no network call is made; acceptance checks Google
 *   first with `googleCheck` and compares `googleFingerprint` at commit.
 */
export type GoogleUse = 'advisory' | 'skip';

const google = (container: MedusaContainer) =>
  container.resolve<GoogleCalendarConnectionModuleService>(GOOGLE_CALENDAR_CONNECTION_MODULE);

async function readSettings(container: MedusaContainer) {
  const [raw] = await container.resolve<AvailabilityModuleService>('availability').listAvailabilitySettings({ id: 'chef-default' });
  if (!raw) throw new AvailabilityPolicyError('unconfigured');
  return availabilitySettingsSchema.parse(raw);
}

/** Requests whose verified Google copies may be ignored: pending requests hold no time. */
async function pendingRequests(container: MedusaContainer, also?: string) {
  const chef = container.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE);
  const pending = new Set<string>(also ? [also] : []);
  for (let skip = 0; ; skip += 250) {
    const events = await chef.listChefEvents({}, { skip, take: 250 });
    for (const event of events) {
      if (event.status === 'pending' && !event.acceptanceToken) pending.add(event.id);
    }
    if (events.length < 250) return pending;
  }
}

function logIncomplete(container: MedusaContainer, read: GoogleRead) {
  if (read.state !== 'incomplete') return;
  // A reason code only: never calendar contents, tokens or ids.
  container.resolve<import('@medusajs/framework/types').Logger>('logger')?.warn(
    `Google availability lookup incomplete (${read.reason}); using internal bookings and the conflicts already read.`,
  );
}

async function loadSchedule(container: MedusaContainer, experienceId: string) {
  const settings = await readSettings(container);
  const experience = await container
    .resolve<ExperienceTypeModuleService>(EXPERIENCE_TYPE_MODULE)
    .retrieveExperienceType(experienceId);
  if (!experience.is_active) throw new AvailabilityPolicyError('inactive');
  const now = DateTime.utc();
  const today = now.setZone(settings.timezone).startOf('day');
  return {
    settings,
    experience,
    now,
    minDate: today
      .plus({ days: advanceNoticeDays(settings, experience) })
      .toISODate()!,
    maxDate: today.plus({ months: 6 }).toISODate()!,
  };
}

/** Reuse one internal-booking read and one paginated Google lookup for a bounded set of days. */
async function calculateDates(
  container: MedusaContainer,
  schedule: Awaited<ReturnType<typeof loadSchedule>>,
  dates: string[],
  ignoreEventId?: string,
  use: GoogleUse = 'advisory',
) {
  const { settings, experience, now } = schedule;
  const candidates = dates.map((date) => ({ date, slots: calculateSlots(date, settings, experience, [], now) }));
  if (!candidates.some((day) => day.slots.length)) return candidates;
  const chef = container.resolve<ChefEventModuleService>(CHEF_EVENT_MODULE);
  const allSlots = candidates.flatMap(day => day.slots);
  const from = allSlots.map(slot => slot.occupiedStart).sort()[0];
  const to = allSlots.map(slot => slot.occupiedEnd).sort().at(-1)!;
  const reservations = await container.resolve<SchedulingModuleService>(SCHEDULING_MODULE).overlapping(from, to);
  const busy: Interval[] = reservations.filter((row) => row.owner_id !== ignoreEventId)
    .map((row) => ({ start: new Date(row.starts_at).toISOString(), end: new Date(row.ends_at).toISOString() }));
  if (settings.google_mode === 'required' && use === 'advisory') {
    // Advisory: a failure never removes internal booking protection or prevents a request. Conflicts already read
    // are kept even when the lookup stops part-way.
    try {
      const read = await readGoogleBusy(google(container), { start: from, end: to }, await pendingRequests(container, ignoreEventId), googleAccess(container));
      if (read.state !== 'off') busy.push(...read.busy);
      logIncomplete(container, read);
    } catch {
      container.resolve<import('@medusajs/framework/types').Logger>('logger')?.warn('Google availability lookup unavailable; using internal bookings only.');
    }
  }
  return candidates.map(({ date, slots }) => ({
    date,
    slots: slots.filter(
      (slot) => !busy.some((interval) => overlaps({ start: slot.occupiedStart, end: slot.occupiedEnd }, interval)),
    ),
  }));
}

export async function availableSlots(
  container: MedusaContainer,
  date: string,
  experienceId: string,
  ignoreEventId?: string,
  use: GoogleUse = 'advisory',
) {
  const schedule = await loadSchedule(container, experienceId);
  const [day] = await calculateDates(container, schedule, [date], ignoreEventId, use);
  return {
    timezone: schedule.settings.timezone,
    date,
    experienceId,
    minDate: schedule.minDate,
    maxDate: schedule.maxDate,
    slots: day.slots,
    experience: schedule.experience,
  };
}

export async function availableCalendar(container: MedusaContainer, experienceId: string, month?: string) {
  const schedule = await loadSchedule(container, experienceId);
  const selectedMonth = month || schedule.minDate.slice(0, 7);
  const first = DateTime.fromISO(`${selectedMonth}-01`, { zone: schedule.settings.timezone });
  if (!/^\d{4}-\d{2}$/.test(selectedMonth) || !first.isValid)
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Choose a valid month.');
  const dates = Array.from({ length: first.daysInMonth! }, (_, index) => first.plus({ days: index }).toISODate()!);
  const result = await calculateDates(container, schedule, dates);
  return {
    month: selectedMonth,
    experienceId,
    timezone: schedule.settings.timezone,
    minDate: schedule.minDate,
    maxDate: schedule.maxDate,
    dates: result.map(({ date, slots }) => ({ date, available: slots.length > 0 })),
  };
}

export async function requireSlot(
  container: MedusaContainer,
  date: string,
  experienceId: string,
  slotStart: string,
  ignoreEventId?: string,
  use: GoogleUse = 'advisory',
) {
  const result = await availableSlots(container, date, experienceId, ignoreEventId, use);
  const slot = result.slots.find((s) => s.start === new Date(slotStart).toISOString());
  if (!slot) throw new AvailabilityPolicyError('unavailable');
  return { ...result, slot };
}

/**
 * What a check depends on locally: the schedule's Google mode and the connection's identity and version. Read from
 * storage only (no network), so acceptance can compare it at commit with the one its Google check was made under.
 */
export async function googleFingerprint(container: MedusaContainer): Promise<string> {
  const settings = await readSettings(container);
  if (settings.google_mode !== 'required') return 'off';
  return fingerprintOf(await google(container).getPrimaryConnection());
}

function fingerprintOf(connection: GoogleCalendarConnection | null): string {
  if (!connection) return 'off';
  return ['google', connection.id, connection.status, connection.calendarId || 'primary', connection.version ?? ''].join('|');
}

export type GoogleVerdict = {
  /** off: not connected or internal only. clear: the whole interval was read and is free. */
  verdict: 'off' | 'clear' | 'conflict' | 'unverified';
  fingerprint: string;
  reason?: string;
};

/**
 * Before an acceptance claims time: read Google for the request's whole occupied interval (buffers included),
 * ignoring only verified copies of pending requests and of this request. A known conflict wins over an incomplete
 * read. Never call this inside a storage transaction or the acceptance lock.
 */
export async function googleCheck(
  container: MedusaContainer,
  input: { eventId: string; start: string; end: string },
): Promise<GoogleVerdict> {
  if ((await readSettings(container)).google_mode !== 'required') return { verdict: 'off', fingerprint: 'off' };
  const read = await readGoogleBusy(google(container), { start: input.start, end: input.end }, await pendingRequests(container, input.eventId), googleAccess(container));
  if (read.state === 'off') return { verdict: 'off', fingerprint: 'off' };
  // The connection this read used, so a reconnect during the read is caught at commit.
  const fingerprint = fingerprintOf(read.connection);
  logIncomplete(container, read);
  if (read.busy.some((interval) => overlaps({ start: input.start, end: input.end }, interval)))
    return { verdict: 'conflict', fingerprint };
  return read.state === 'complete' ? { verdict: 'clear', fingerprint } : { verdict: 'unverified', fingerprint, reason: read.reason };
}
