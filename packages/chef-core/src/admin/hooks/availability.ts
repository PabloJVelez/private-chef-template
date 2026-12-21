import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sdk } from '../sdk';
import type { Settings } from '../../lib/availability/slots';

const QUERY_KEY = ['availability'];

export const useAdminAvailability = () => useQuery({
  queryKey: QUERY_KEY,
  queryFn: () => sdk.admin.availability.get(),
});

export const useAdminSaveAvailabilityMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: Settings) => sdk.admin.availability.save(settings),
    onSuccess: (response) => {
      queryClient.setQueryData(QUERY_KEY, response);
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
};

/** The times the storefront offers now for a date and experience: never served from the cache. */
export const useAdminArrivalTimes = (date: string, experienceId: string) => useQuery({
  queryKey: [...QUERY_KEY, 'arrival-times', date, experienceId],
  queryFn: () => sdk.admin.availability.preview(date, experienceId),
  enabled: /^\d{4}-\d{2}-\d{2}$/.test(date) && !!experienceId,
  staleTime: 0,
  gcTime: 0,
  retry: false,
});

export const useAdminGoogleCalendarStatus = () => useQuery({
  queryKey: [...QUERY_KEY, 'google'],
  queryFn: () => sdk.admin.availability.google(),
});
