import type { Client } from '@medusajs/js-sdk';
import type { NoticeRule, Settings } from '../../lib/availability/slots';

export type ArrivalTime = { start: string; time: string; label: string };

export class AdminAvailabilityResource {
  constructor(private client: Client) {}
  get() {
    return this.client.fetch<{ settings: Settings | null; initial_notice_rules?: NoticeRule[] }>('/admin/availability');
  }
  save(settings: Settings) {
    return this.client.fetch<{ settings: Settings }>('/admin/availability', { method: 'POST', body: settings });
  }
  /** The arrival times the storefront offers for this date and experience. */
  preview(date: string, experienceId: string) {
    return this.client.fetch<{ timezone: string; date: string; experienceId: string; slots: ArrivalTime[] }>(
      '/admin/availability/preview',
      { query: { date, experience_id: experienceId } },
    );
  }
}
