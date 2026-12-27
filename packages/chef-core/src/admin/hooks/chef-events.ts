import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { sdk } from '../sdk'
import type { EventChanges } from '../../lib/chef-event-changes'
import type { AdminCreateChefEventDTO, AdminRevisedChefEventDTO } from '../sdk/admin-chef-events'

const QUERY_KEY = ['chef-events']

export const useAdminRetrieveChefEvent = (id: string, options?: { enabled?: boolean }) => {
  return useQuery<AdminRevisedChefEventDTO>({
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

/**
 * A change to one pending request. Its answer is shown at once, and the event and every calendar range are read again
 * whatever the answer was: a change may have been saved even if its answer was lost or a conflict.
 */
function useChangeChefEvent<Input, Output extends { chefEvent: AdminRevisedChefEventDTO }>(
  id: string,
  change: (input: Input) => Promise<Output>,
  mode: 'standard' | 'booking-cancellation' = 'standard',
) {
  const queryClient = useQueryClient()
  return useMutation({
    // Never queue a cancellation for an automatic send on reconnect. Only the chef may retry it.
    ...(mode === 'booking-cancellation' ? { networkMode: 'always' as const, retry: false } : {}),
    mutationFn: change,
    onSuccess: ({ chefEvent }) => queryClient.setQueryData([...QUERY_KEY, id], chefEvent),
    onSettled: async () => {
      const refresh = queryClient.invalidateQueries({ queryKey: QUERY_KEY })
      if (mode !== 'booking-cancellation') return refresh
      // A lost POST reply and a stalled GET must not trap the chef in the modal. Let the read finish
      // in the background, but surface an uncertain result and enable Close even when it has not.
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([refresh, new Promise<void>((resolve) => { timer = setTimeout(resolve, 3000) })])
      } finally {
        clearTimeout(timer)
      }
    },
  })
}

export const useAdminUpdateChefEventMutation = (id: string) =>
  useChangeChefEvent(id, ({ expectedRevision, changes }: { expectedRevision: string; changes: EventChanges }) =>
    sdk.admin.chefEvents.update(id, expectedRevision, changes))

export const useAdminRejectChefEventMutation = (id: string) =>
  useChangeChefEvent(id, (data: { expectedRevision: string; rejectionReason: string; chefNotes?: string }) => sdk.admin.chefEvents.reject(id, data))

export const useAdminCancelBookingMutation = (id: string) =>
  useChangeChefEvent(id, (expectedRevision: string) => sdk.admin.chefEvents.cancelBooking(id, expectedRevision), 'booking-cancellation')

export const useAdminFinishCancellationMutation = (id: string) =>
  useChangeChefEvent(id, () => sdk.admin.chefEvents.finishCancellation(id), 'booking-cancellation')

export const useAdminCancelChefEventMutation = (id: string) =>
  useChangeChefEvent(id, (expectedRevision: string) => sdk.admin.chefEvents.cancel(id, expectedRevision))

export const useAdminAcceptChefEventMutation = (id: string) =>
  useChangeChefEvent(id, (data: { expectedRevision: string; expectedTotalPrice: number; expectedDurationMinutes: number; expectedTicketsEnabled: boolean; requestKey: string; chefNotes?: string; emailGuest: boolean }) =>
    sdk.admin.chefEvents.accept(id, data))

export const useAdminResumeAcceptanceMutation = (id: string) =>
  useChangeChefEvent(id, () => sdk.admin.chefEvents.resumeAcceptance(id))

export const useAdminConfirmRescheduleMutation = (id: string) =>
  useChangeChefEvent(id, (reference: string) => sdk.admin.chefEvents.confirmReschedule(reference))

export const useAdminRecoverRescheduleMutation = (id: string) =>
  useChangeChefEvent(id, (reference: string) => sdk.admin.chefEvents.recoverReschedule(reference))

export const useAdminPreviewRescheduleMutation = (eventId: string) =>
  useMutation({ mutationFn: (data: { date: string; slotStart: string }) => sdk.admin.chefEvents.previewReschedule({ eventId, ...data }) })

/** Opening, stopping and checking ticket sales. Read again whatever the answer was. */
export const useAdminTicketSalesMutation = (id: string, stripeMode?: 'test' | 'live') => {
  const queryClient = useQueryClient()
  return useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (action: 'open' | 'stop' | 'check') =>
      action === 'check' ? sdk.admin.chefEvents.checkTicketSales(id) : { unanswered: 0, authorizationHolds: [] as string[], ...(await sdk.admin.chefEvents.setTicketSales(id, action === 'open', stripeMode)) },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}

export const useAdminRefundTicketOrderMutation = (id: string) => {
  const queryClient = useQueryClient()
  return useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: (data: { orderId: string; expectedRefundCents: number }) => sdk.admin.chefEvents.refundTicketOrder(id, data),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}

/** The server answered, and refused. Anything else (no answer, a 5xx) leaves open whether the change was saved. */
export const refusalOf = (error: unknown): { status: number; message: string } | null => {
  const { status, message } = (error ?? {}) as { status?: number; message?: string }
  return status && status >= 400 && status < 500 ? { status, message: message ?? 'The change was refused.' } : null
}
