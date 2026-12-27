import type { Client } from '@medusajs/js-sdk';
import type { NoticeRule, Settings } from '../../lib/availability/slots';

export type GoogleCalendarStatus = {
  /** This store is set up for Google sign-in. */
  available: boolean;
  /** `required`: calendar checks are on. */
  mode: 'required' | 'internal_only';
  /** Sent back with the next command, so one from an outdated page is refused. */
  revision: string | null;
  generation: string;
  connection: null | { status: 'active' | 'needs_attention'; reason: 'setup' | 'restored' | 'reconnect' | null };
};

export type ArrivalTime = { start: string; time: string; label: string };

export class AdminAvailabilityResource {
  constructor(private client: Client) {}
  get() {
    return this.client.fetch<{ settings: Settings | null; initial_notice_rules?: NoticeRule[] }>('/admin/availability');
  }
  save(settings: Settings) {
    return this.client.fetch<{ settings: Settings }>('/admin/availability', { method: 'POST', body: settings });
  }
  /** Whether conflict checks use Google Calendar (local state only). */
  google() {
    return this.client.fetch<GoogleCalendarStatus>('/admin/availability/google');
  }
  /** Google's sign-in page, for connecting or reconnecting. */
  connectGoogle = (body: { expectedGeneration: string }) =>
    this.client.fetch<{ url: string }>('/admin/google-calendar/connect', { method: 'POST', body });
  setGoogleChecks = (body: { enabled: boolean; expectedGeneration: string; expectedRevision: string }) =>
    this.client.fetch<GoogleCalendarStatus>('/admin/google-calendar/checks', { method: 'POST', body });
  disconnectGoogle = (body: { expectedGeneration: string; expectedRevision: string | null }) =>
    this.client.fetch<GoogleCalendarStatus>('/admin/google-calendar/disconnect', { method: 'POST', body });
  /** The arrival times the storefront offers for this date and experience. */
  preview(date: string, experienceId: string) {
    return this.client.fetch<{ timezone: string; date: string; experienceId: string; slots: ArrivalTime[] }>(
      '/admin/availability/preview',
      { query: { date, experience_id: experienceId } },
    );
  }
}
