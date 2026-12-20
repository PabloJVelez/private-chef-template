"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { WorkspaceCalendar } from "./workspace-calendar"
import "../../../styles/workspace-calendar.css"

import { useNavigate, useSearchParams, type SetURLSearchParams } from "react-router-dom"
import { DateTime } from "luxon"
import { Button, Text, Tooltip, useDataTable } from "@medusajs/ui"

import {
  CALENDAR_STATUSES_URL_PARAM,
  type ChefEventCalendarStatus,
  calendarStatusSetsEqual,
  DEFAULT_CALENDAR_STATUSES,
  parseCalendarStatusesUrlParam,
  serializeCalendarStatusesUrlParam,
  sortCalendarStatuses,
} from "../../../../lib/chef-event-calendar-status-params"
import { ChefEventCalendarFilterBar } from "./chef-event-calendar-filter-bar"
import {
  CHEF_CALENDAR_FILTER_TABLE_DATA,
  chefCalendarFilterColumns,
  chefCalendarFilterDefinitions,
  getChefCalendarFilterRowId,
} from "./chef-event-calendar-filter-table"
import { useAdminWorkspaceCalendar } from '../../../hooks/chef-workspace'
import { calendarRangeKey, type CalendarView, type VisibleCalendarRange } from '../../../lib/workspace-calendar-range'

const MOBILE_MEDIA_QUERY = "(max-width: 767px)"
const CALENDAR_DATE_PARAM = "date"
const CALENDAR_VIEW_PARAM = "view"

const isSupportedView = (value: string | null): value is CalendarView => {
  return value === "month" || value === "agenda" || value === "day"
}

const parseQueryDate = (value: string | null): Date | null => {
  if (!value) {
    return null
  }
  const dt = DateTime.fromISO(value)
  if (!dt.isValid) {
    return null
  }
  return dt.startOf("day").toJSDate()
}

function getInitialCalendarView(): CalendarView {
  if (typeof window === "undefined") {
    return "month"
  }
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches ? "agenda" : "month"
}

function isChefEventCalendarStatus(v: unknown): v is ChefEventCalendarStatus {
  return (
    v === "pending" ||
    v === "confirmed" ||
    v === "cancelled" ||
    v === "completed"
  )
}

/**
 * Collapse default status selection so the Status chip hides (Medusa orders pattern).
 * Preserves `{ _rid: [] }` while the chef is configuring a newly added filter.
 */
function normalizeCalendarFilteringState(next: Record<string, unknown>): Record<string, unknown> {
  if (!("_rid" in next)) {
    return {}
  }
  const rid = next._rid
  if (!Array.isArray(rid)) {
    return {}
  }
  if (rid.length === 0) {
    return { _rid: [] }
  }
  const sorted = sortCalendarStatuses(rid.filter(isChefEventCalendarStatus))
  if (sorted.length === 0) {
    return { _rid: [] }
  }
  if (calendarStatusSetsEqual(sorted, DEFAULT_CALENDAR_STATUSES)) {
    return {}
  }
  return { _rid: sorted }
}

function syncStatusesUrlFromFiltering(
  normalized: Record<string, unknown>,
  setSearchParams: SetURLSearchParams
) {
  if (!("_rid" in normalized)) {
    setSearchParams((prev) => {
      const n = new URLSearchParams(prev)
      n.delete(CALENDAR_STATUSES_URL_PARAM)
      return n
    })
    return
  }
  const rid = normalized._rid
  if (!Array.isArray(rid) || rid.length === 0) {
    return
  }
  const sorted = sortCalendarStatuses(rid.filter(isChefEventCalendarStatus))
  setSearchParams((prev) => {
    const n = new URLSearchParams(prev)
    const serialized = serializeCalendarStatusesUrlParam(sorted)
    if (serialized === null) {
      n.delete(CALENDAR_STATUSES_URL_PARAM)
    } else {
      n.set(CALENDAR_STATUSES_URL_PARAM, serialized)
    }
    return n
  })
}

/** The template's calendar without its Google Calendar status and cancellation review (a later phase). */
export const ChefEventCalendar = () => {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()

  const queryView = searchParams.get(CALENDAR_VIEW_PARAM)
  const view: CalendarView = isSupportedView(queryView) ? queryView : getInitialCalendarView()
  const dateParam = searchParams.get(CALENDAR_DATE_PARAM)
  // Without a date in the URL: the moment the page opened, not a new one at every render
  const date = useMemo(() => parseQueryDate(dateParam) ?? new Date(), [dateParam])

  const updateCalendarParams = useCallback(
    (nextDate: Date, nextView: CalendarView) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        next.set(CALENDAR_DATE_PARAM, DateTime.fromJSDate(nextDate).toISODate() ?? "")
        next.set(CALENDAR_VIEW_PARAM, nextView)
        return next
      })
    },
    [setSearchParams]
  )

  const statusesQuery = searchParams.get(CALENDAR_STATUSES_URL_PARAM) ?? ""
  const [filtering, setFiltering] = useState<Record<string, unknown>>({})

  useEffect(() => {
    if (!statusesQuery.trim()) {
      setFiltering((prev) => (Object.keys(prev).length === 0 ? prev : {}))
      return
    }
    const parsed = parseCalendarStatusesUrlParam(statusesQuery)
    setFiltering((prev) => {
      const prevRid = prev._rid
      if (Array.isArray(prevRid) && JSON.stringify(prevRid) === JSON.stringify(parsed)) {
        return prev
      }
      return { _rid: parsed }
    })
  }, [statusesQuery])

  const handleFilteringChange = useCallback(
    (next: Record<string, unknown>) => {
      const normalized = normalizeCalendarFilteringState(next)
      setFiltering(normalized)
      syncStatusesUrlFromFiltering(normalized, setSearchParams)
    },
    [setSearchParams]
  )

  const filterTable = useDataTable({
    columns: chefCalendarFilterColumns,
    data: CHEF_CALENDAR_FILTER_TABLE_DATA,
    getRowId: getChefCalendarFilterRowId,
    rowCount: 1,
    filters: chefCalendarFilterDefinitions,
    filtering: {
      state: filtering,
      onFilteringChange: handleFilteringChange,
    },
    pagination: {
      state: { pageIndex: 0, pageSize: 10 },
      onPaginationChange: () => {},
    },
  })

  const handleClearCalendarFilters = useCallback(() => {
    filterTable.clearFilters()
  }, [filterTable])

  const effectiveStatuses = useMemo(
    () => parseCalendarStatusesUrlParam(statusesQuery),
    [statusesQuery]
  )

  const [visibleRange, setVisibleRange] = useState<VisibleCalendarRange | null>(null)
  const rangeReady = visibleRange?.key === calendarRangeKey(date, view)
  const { data, isLoading, isError, error, refetch } = useAdminWorkspaceCalendar({
    statuses: effectiveStatuses,
    start: visibleRange?.start ?? "",
    end: visibleRange?.end ?? "",
  }, { enabled: rangeReady })
  const loading = !rangeReady || isLoading
  const failed = rangeReady && isError
  const events = !rangeReady || isError ? [] : data?.entries ?? []
  const handleRange = useCallback((next: VisibleCalendarRange) => {
    setVisibleRange((previous) => previous?.key === next.key && previous.start === next.start && previous.end === next.end ? previous : next)
  }, [])

  return (
    <div className="flex w-full min-w-0 flex-col divide-y">
      <div className="flex flex-col gap-2 px-4 py-3 text-xs text-ui-fg-subtle sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ui-fg-subtle">
        <span>Times shown in {DateTime.local().zoneName}</span>
        <Tooltip content="Pending requests show requested time, not confirmed appointments. Open an event for details. Protected time is available in event tooltips. An empty calendar does not mean the chef is available.">
          <button type="button" className="underline underline-offset-2">About this calendar</button>
        </Tooltip>
      </div>
      </div>

      {failed && (
        <div role="alert" className="px-4 py-3 sm:px-6">
          <Text>Calendar unavailable. {error instanceof Error ? error.message : 'Could not load the complete range.'}</Text>
          <Button size="small" variant="secondary" onClick={() => refetch()}>Retry</Button>
        </div>
      )}
      <ChefEventCalendarFilterBar instance={filterTable} onClearAll={handleClearCalendarFilters} />
      <WorkspaceCalendar
        date={date}
        view={view}
        entries={events}
        loading={loading}
        failed={failed}
        onNavigate={updateCalendarParams}
        onRange={handleRange}
        onSelectEvent={(entry) => navigate(entry.detailPath)}
      />
    </div>
  )
}

export default ChefEventCalendar
