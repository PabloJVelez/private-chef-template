import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { sdk } from '../sdk'
import type { AdminChefEventDTO, AdminCreateChefEventDTO } from '../sdk/admin-chef-events'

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

export const useAdminCreateChefEventMutation = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (data: AdminCreateChefEventDTO) => {
      return await sdk.admin.chefEvents.create(data)
    },
    // A create may have committed even if its response was lost. Refresh before the chef checks Events.
    onSettled: () => {
      return queryClient.invalidateQueries({ queryKey: QUERY_KEY })
    },
  })
}
