import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sdk } from '../sdk';
import type { GoogleCalendarStatus } from '../sdk/admin-availability';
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

const GOOGLE_KEY = [...QUERY_KEY, 'google'];

export const useAdminGoogleCalendarStatus = () => useQuery({
  queryKey: GOOGLE_KEY,
  queryFn: () => sdk.admin.availability.google(),
});

/** Every answer, refusals and lost ones included, is followed by the status as it is now. */
const useGoogleCommand = <T,>(run: (input: T) => Promise<GoogleCalendarStatus>) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => queryClient.invalidateQueries({ queryKey: GOOGLE_KEY }),
  });
};
export const useAdminGoogleChecksMutation = () => useGoogleCommand(sdk.admin.availability.setGoogleChecks);
export const useAdminGoogleDisconnectMutation = () => useGoogleCommand(sdk.admin.availability.disconnectGoogle);
export const useAdminGoogleConnectMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: sdk.admin.availability.connectGoogle,
    onError: () => queryClient.invalidateQueries({ queryKey: GOOGLE_KEY }),
  });
};
