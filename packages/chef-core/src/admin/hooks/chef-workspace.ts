import { useQuery } from '@tanstack/react-query';
import { sdk } from '../sdk';
import type { AdminListChefEventsQuery } from '../sdk/admin-chef-events';
import type { WorkspaceCalendarQuery } from '../sdk/admin-chef-workspace';

/** Where the storefront serves this store's relative image paths. */
export function useStorefrontUrl() {
  const { data } = useQuery({
    queryKey: ['chef-workspace', 'storefront'],
    queryFn: () => sdk.admin.chefWorkspace.storefront(),
    staleTime: Infinity,
  });
  return data?.url ?? null;
}

/** Whether this store sends email (undefined until known). */
export function useEmailEnabled() {
  const { data } = useQuery({
    queryKey: ['chef-workspace', 'notifications'],
    queryFn: () => sdk.admin.chefWorkspace.notifications(),
  });
  return data?.email_enabled;
}

/** Whether accepting makes a draft ticket (undefined until known). */
export function useTicketsEnabled() {
  const { data } = useQuery({
    queryKey: ['chef-workspace', 'notifications'],
    queryFn: () => sdk.admin.chefWorkspace.notifications(),
  });
  return data?.tickets_enabled;
}

// Existing event mutations already invalidate this prefix, including these read projections.
export function useAdminWorkspaceRequests(query: AdminListChefEventsQuery = {}) {
  return useQuery({
    queryKey: ['chef-events', 'workspace-requests', query],
    queryFn: () => sdk.admin.chefWorkspace.requests(query),
  });
}
export function useAdminWorkspaceCalendar(query: WorkspaceCalendarQuery, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['chef-events', 'workspace-calendar', query],
    enabled: options.enabled,
    // Never carry entries from another range/filter forward while this range loads.
    queryFn: ({ signal }) => sdk.admin.chefWorkspace.calendar(query, signal),
    retry: false,
  });
}
