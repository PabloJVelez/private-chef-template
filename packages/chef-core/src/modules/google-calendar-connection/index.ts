/**
 * PILOT STUB of apps/medusa/src/modules/google-calendar-connection. Same module name and the read methods
 * lib/availability/google-busy.ts calls, with no tables, no OAuth tokens and no Google calls. The pilot seeds
 * `google_mode: "internal_only"`; if a schedule is switched to "required", the stub
 * reports no connection, nothing is read and availability uses internal bookings only.
 * The real module is not part of chef-core until the Google Calendar integration is ported.
 */
import { Module } from "@medusajs/framework/utils"
import GoogleCalendarConnectionModuleService from "./service"

export const GOOGLE_CALENDAR_CONNECTION_MODULE = "googleCalendarConnectionModuleService"

export default Module(GOOGLE_CALENDAR_CONNECTION_MODULE, {
  service: GoogleCalendarConnectionModuleService,
})
