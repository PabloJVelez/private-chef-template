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
function useChangeChefEvent<Input, Output extends { chefEvent: AdminRevisedChefEventDTO }>(id: string, change: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: change,
    onSuccess: ({ chefEvent }) => queryClient.setQueryData([...QUERY_KEY, id], chefEvent),
    onSettled: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  })
}

export const useAdminUpdateChefEventMutation = (id: string) =>
  useChangeChefEvent(id, ({ expectedRevision, changes }: { expectedRevision: string; changes: EventChanges }) =>
    sdk.admin.chefEvents.update(id, expectedRevision, changes))

export const useAdminRejectChefEventMutation = (id: string) =>
  useChangeChefEvent(id, (data: { expectedRevision: string; rejectionReason: string; chefNotes?: string }) => sdk.admin.chefEvents.reject(id, data))

export const useAdminCancelBookingMutation = (id: string) =>
  useChangeChefEvent(id, (expectedRevision: string) => sdk.admin.chefEvents.cancelBooking(id, expectedRevision))

export const useAdminFinishCancellationMutation = (id: string) =>
  useChangeChefEvent(id, () => sdk.admin.chefEvents.finishCancellation(id))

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

/** The server answered, and refused. Anything else (no answer, a 5xx) leaves open whether the change was saved. */
export const refusalOf = (error: unknown): { status: number; message: string } | null => {
  const { status, message } = (error ?? {}) as { status?: number; message?: string }
  return status && status >= 400 && status < 500 ? { status, message: message ?? 'The change was refused.' } : null
}
