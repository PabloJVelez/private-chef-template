/** PILOT STUB: see ./index.ts. */
class GoogleCalendarConnectionModuleService {
  async getPrimaryConnection(): Promise<{ id: string; status: string } | null> {
    return null
  }

  async listGoogleCalendarSyncMaps(
    _filters: Record<string, unknown> = {},
    _config: Record<string, unknown> = {}
  ): Promise<{ connectionId: string; chefEventId: string; googleEventId: string }[]> {
    return []
  }
}

export default GoogleCalendarConnectionModuleService
