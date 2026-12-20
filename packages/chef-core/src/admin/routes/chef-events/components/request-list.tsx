import { useState } from "react"
import {
  Badge,
  DataTable,
  Heading,
  Text,
  createDataTableColumnHelper,
  createDataTableFilterHelper,
  useDataTable,
  type DataTableFilteringState,
  type DataTablePaginationState,
} from "@medusajs/ui"
import { DateTime } from "luxon"
import { useNavigate } from "react-router-dom"
import type { RequestSummary } from "../../../../lib/chef-workspace/contracts"
import { useAdminWorkspaceRequests } from "../../../hooks/chef-workspace"
import { STATUS_COLORS, statusOptions } from "../schemas"

const columnHelper = createDataTableColumnHelper<RequestSummary>()
const filterHelper = createDataTableFilterHelper<RequestSummary>()

const columns = [
  columnHelper.accessor("title", { header: "Guest" }),
  columnHelper.accessor("category", { header: "Experience" }),
  columnHelper.accessor("requestedTime", {
    header: "Requested for",
    cell: ({ row }) => {
      const { requestedTime, timeZone } = row.original
      return requestedTime
        ? DateTime.fromISO(requestedTime.start, { zone: timeZone }).toFormat("ccc, LLL d, yyyy, h:mm a ZZZZ")
        : "No date"
    },
  }),
  columnHelper.accessor("status", {
    header: "Status",
    cell: ({ getValue }) => (
      <Badge size="2xsmall" color={STATUS_COLORS[getValue()]}>
        {statusOptions.find((option) => option.value === getValue())?.label ?? getValue()}
      </Badge>
    ),
  }),
]
const filters = [filterHelper.accessor("status", { type: "select", label: "Status", options: statusOptions })]

/** Every request, whatever its date: the calendar only shows the dates in view. Read-only, like the calendar. */
export const RequestList = () => {
  const navigate = useNavigate()
  const [search, setSearch] = useState("")
  const [filtering, setFiltering] = useState<DataTableFilteringState>({})
  const [pagination, setPagination] = useState<DataTablePaginationState>({ pageIndex: 0, pageSize: 20 })
  const firstPage = () => setPagination((current) => ({ ...current, pageIndex: 0 }))
  const statuses = filtering.status as RequestSummary["status"][] | undefined

  const { data, isLoading, isError } = useAdminWorkspaceRequests({
    limit: pagination.pageSize,
    offset: pagination.pageIndex * pagination.pageSize,
    ...(search.trim() ? { q: search.trim() } : {}),
    ...(statuses?.length ? { statuses } : {}),
  })
  const table = useDataTable({
    columns,
    filters,
    data: data?.items ?? [],
    getRowId: (request) => request.id,
    rowCount: data?.count ?? 0,
    isLoading,
    onRowClick: (_event, request) => navigate(request.detailPath),
    search: { state: search, onSearchChange: (value) => { setSearch(value); firstPage() } },
    filtering: { state: filtering, onFilteringChange: (value) => { setFiltering(value); firstPage() } },
    pagination: { state: pagination, onPaginationChange: setPagination },
  })

  return (
    <DataTable instance={table}>
      <DataTable.Toolbar className="flex flex-col items-start justify-between gap-2 md:flex-row md:items-center">
        <Heading level="h2">Requests</Heading>
        <div className="flex items-center gap-2">
          <DataTable.FilterMenu tooltip="Filter by status" />
          <DataTable.Search placeholder="Search by name or experience" />
        </div>
      </DataTable.Toolbar>
      {isError ? (
        <Text className="px-6 py-4 text-ui-fg-error">The requests could not be loaded. Reload the page to try again.</Text>
      ) : (
        <>
          <DataTable.Table
            emptyState={{
              empty: { heading: "No requests yet", description: "Requests from the storefront appear here." },
              filtered: { heading: "No matching requests", description: "Change the search or the filter." },
            }}
          />
          <DataTable.Pagination />
        </>
      )}
    </DataTable>
  )
}
