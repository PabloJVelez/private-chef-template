/**
 * The chef's Google Calendar connection (Phase 5.1B): one row per store, and its single-use sign-in attempts. This
 * module owns both tables and nothing else: it makes no network request and holds only sealed values. Sign-in,
 * encryption, refresh and locking are in lib/google. Sync records are not part of it yet.
 */
import { Module } from "@medusajs/framework/utils"
import GoogleCalendarConnectionModuleService from "./service"

export const GOOGLE_CALENDAR_CONNECTION_MODULE = "googleCalendarConnectionModuleService"

export default Module(GOOGLE_CALENDAR_CONNECTION_MODULE, {
  service: GoogleCalendarConnectionModuleService,
})
