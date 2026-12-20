import { useQuery } from '@tanstack/react-query'
import { sdk } from '../sdk'
import type { AdminChefEventDTO } from '../sdk/admin-chef-events'

const QUERY_KEY = ['chef-events']

export const useAdminRetrieveChefEvent = (id: string, options?: { enabled?: boolean }) => {
  return useQuery<AdminChefEventDTO>({
    queryKey: [...QUERY_KEY, id],
    enabled: options?.enabled !== false && !!id,
    queryFn: async () => {
      return sdk.admin.chefEvents.retrieve(id)
    },
  })
}
