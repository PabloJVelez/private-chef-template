/**
 * PILOT STUB of apps/medusa/src/modules/google-calendar-connection. Same module name and the two read methods
 * lib/availability/query.ts calls, with no tables, no OAuth tokens and no Google calls. The pilot seeds
 * `google_mode: "internal_only"`, so query.ts never reaches it; if a schedule is switched to "required", the stub
 * reports no connection and query.ts keeps its own fallback (internal bookings only).
 * The real module is not part of chef-core until the Google Calendar integration is ported.
 */
import { Module } from "@medusajs/framework/utils"
import GoogleCalendarConnectionModuleService from "./service"

export const GOOGLE_CALENDAR_CONNECTION_MODULE = "googleCalendarConnectionModuleService"

export default Module(GOOGLE_CALENDAR_CONNECTION_MODULE, {
  service: GoogleCalendarConnectionModuleService,
})
