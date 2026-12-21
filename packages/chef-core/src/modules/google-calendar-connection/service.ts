/**
 * PILOT STUB: see ./index.ts. No tables, no OAuth tokens and no Google calls: a store is never connected, so
 * lib/availability/google-busy.ts reads nothing (zero egress). The real module (connection, encrypted tokens and
 * verified mirrors) needs the storage proposed for Phase 5.1 and is not added until that is approved.
 */
export type GoogleCalendarConnection = {
  id: string
  /** Only `active` is read; anything else is a connection that needs attention. */
  status: string
  calendarId?: string | null
  /** Changes whenever the connection is reconnected or reconfigured, so a check made before it is stale. */
  version?: string | null
}

export type GoogleCalendarSyncMap = {
  connectionId: string
  /** Only a versioned map for the current connection can identify a copy to ignore. */
  connectionVersion?: string | null
  chefEventId: string
  googleEventId: string
}

class GoogleCalendarConnectionModuleService {
  async getPrimaryConnection(): Promise<GoogleCalendarConnection | null> {
    return null
  }

  /** A current access token for this connection. The stub has none. */
  async accessToken(_connectionId: string): Promise<string> {
    throw new Error("Google Calendar is not connected.")
  }

  async listGoogleCalendarSyncMaps(
    _filters: Record<string, unknown> = {},
    _config: Record<string, unknown> = {}
  ): Promise<GoogleCalendarSyncMap[]> {
    return []
  }
}

export default GoogleCalendarConnectionModuleService
