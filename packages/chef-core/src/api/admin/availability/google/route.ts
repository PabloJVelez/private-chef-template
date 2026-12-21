import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import AvailabilityModuleService from '../../../../modules/availability/service';
import type GoogleCalendarConnectionModuleService from '../../../../modules/google-calendar-connection/service';
import { GOOGLE_CALENDAR_CONNECTION_MODULE } from '../../../../modules/google-calendar-connection';

/**
 * Google Calendar status for Settings > Availability (Phase 5.1). Local reads only: no Google request, and only the
 * connection's state, never its calendar, account or tokens.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const [settings] = await req.scope
    .resolve<AvailabilityModuleService>('availability')
    .listAvailabilitySettings({ id: 'chef-default' });
  const connection = await req.scope
    .resolve<GoogleCalendarConnectionModuleService>(GOOGLE_CALENDAR_CONNECTION_MODULE)
    .getPrimaryConnection();
  res.json({
    mode: settings?.google_mode ?? 'internal_only',
    connection: connection ? { status: connection.status === 'active' ? 'active' : 'needs_attention' } : null,
  });
}
