import { Badge, Button, Container, Heading, Label, Prompt, Switch, Text } from '@medusajs/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  useAdminGoogleCalendarStatus,
  useAdminGoogleChecksMutation,
  useAdminGoogleConnectMutation,
  useAdminGoogleDisconnectMutation,
} from '../../hooks/availability';
import { refusalOf } from '../../hooks/chef-events';
import type { GoogleCalendarStatus } from '../../sdk/admin-availability';

const GOOGLE_ACCESS = 'https://myaccount.google.com/connections';

/** What Google sign-in came back with (`?google=`): a word from the server, never a detail. */
const RESULTS: Record<string, { ok?: boolean; text: string }> = {
  connected: { ok: true, text: 'Google Calendar is connected.' },
  denied: { text: 'Google Calendar was not connected: access was not allowed.' },
  expired: { text: 'That sign-in was already used, has expired or was started somewhere else. Check the status below, then start again if you need to.' },
  changed: { text: 'The connection changed in another window during sign-in, so nothing was changed here. Check the status below.' },
  access: { text: 'Google did not give the access needed. Start again and allow viewing your calendar events.' },
  failed: { text: 'Google sign-in could not be finished. Start again.' },
  unavailable: { text: 'Google Calendar is not set up for this store yet.' },
};

const badgeOf = (data: GoogleCalendarStatus): ['grey' | 'green' | 'orange', string] =>
  !data.connection ? ['grey', 'Not connected']
  : data.connection.status === 'needs_attention' ? ['orange', 'Needs attention']
  : ['green', 'Connected'];

const connectionText = ({ connection, available }: GoogleCalendarStatus) =>
  !connection
    ? available
      ? 'Connect your calendar so that busy events can block arrival times. This only reads when you are busy: nothing is added to or changed in your calendar.'
      : 'Google Calendar is not set up for this store yet, so it cannot be connected. Add personal appointments under Days off & special hours.'
    : connection.status === 'active'
    ? 'Your calendar is read only to see when you are busy. Nothing is added to it or changed.'
    : connection.reason === 'setup'
    ? 'This store’s Google Calendar settings are incomplete, so your calendar cannot be read. Reconnecting will not help until they are fixed.'
    : connection.reason === 'restored'
    ? 'This store was restored from an earlier copy, so its Google Calendar sign-in was removed. Reconnect or disconnect.'
    : 'Google no longer accepts this sign-in. Reconnect to use your calendar again.';

const checksText = ({ mode, connection }: GoogleCalendarStatus) =>
  mode !== 'required' ? 'Off: arrival times and acceptance use your working hours, notice rules and bookings only.'
  : connection?.status === 'active' ? 'On: busy events hide overlapping arrival times, including preparation, travel and cleanup. Accepting a request checks your calendar first.'
  : connection ? 'On, but your calendar cannot be read: accepting a request waits until it can. Arrival times use your working hours and bookings only.'
  : 'On, but nothing is checked until a calendar is connected.';

/** Google Calendar in Settings > Availability: connect, reconnect, turn checks on or off, disconnect. */
export default function GoogleCalendarPanel({ unsaved }: { unsaved: boolean }) {
  const { data, isError, isFetching, refetch } = useAdminGoogleCalendarStatus();
  const connect = useAdminGoogleConnectMutation();
  const checks = useAdminGoogleChecksMutation();
  const disconnect = useAdminGoogleDisconnectMutation();
  const [params, setParams] = useSearchParams();
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const word = params.get('google') ?? '';
  const result = Object.prototype.hasOwnProperty.call(RESULTS, word) ? RESULTS[word] : undefined;
  const busy = connect.isPending || checks.isPending || disconnect.isPending || leaving || isFetching;

  const run = async (command: () => Promise<unknown>) => {
    setProblem(undefined);
    if (word) setParams((now) => { now.delete('google'); return now; }, { replace: true });
    try {
      await command();
    } catch (error) {
      setProblem(refusalOf(error)?.message ?? 'We could not confirm the result. The status shown here is the current one: check it before trying again.');
    }
  };
  const signIn = () => run(async () => {
    const { url } = await connect.mutateAsync({ expectedGeneration: data!.generation });
    setLeaving(true);
    window.location.assign(url);
  });

  if (!data)
    return (
      <Container className="space-y-3">
        <Heading level="h2">Google Calendar</Heading>
        <Text size="small" className="text-ui-fg-subtle">{isError ? 'The Google Calendar status could not be loaded.' : 'Checking…'}</Text>
        {isError && <Button type="button" size="small" variant="secondary" onClick={() => refetch()}>Retry</Button>}
      </Container>
    );
  const [color, label] = badgeOf(data);
  const { connection, available, generation, revision } = data;
  const on = data.mode === 'required';
  return (
    <Container className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level="h2">Google Calendar</Heading>
        <Badge color={color}>{label}</Badge>
      </div>
      {result && !problem && (
        <Text size="small" role="status" className={result.ok ? 'text-ui-fg-base' : 'text-ui-fg-error'}>{result.text}{result.ok && !on ? ' Turn on calendar checks below when you are ready.' : ''}</Text>
      )}
      {problem && <Text size="small" role="alert" className="text-ui-fg-error">{problem}</Text>}
      <Text size="small" className="text-ui-fg-subtle">{connectionText(data)}</Text>
      {(connection || on) && (
        <div className="flex items-start gap-3">
          <Switch
            type="button"
            className="shrink-0"
            id="google-calendar-checks"
            checked={on}
            aria-describedby="google-calendar-checks-help"
            disabled={busy || !revision || (!on && connection?.status !== 'active')}
            onCheckedChange={(enabled) => run(() => checks.mutateAsync({ enabled, expectedGeneration: generation, expectedRevision: revision! }))}
          />
          <div>
            <Label htmlFor="google-calendar-checks">Calendar checks</Label>
            <Text id="google-calendar-checks-help" size="small" className="text-ui-fg-subtle">
              {revision ? checksText(data) : 'Save your availability first.'}
            </Text>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {available && (
          <Button type="button" size="small" variant={connection?.status === 'active' ? 'secondary' : 'primary'} disabled={busy || unsaved} isLoading={connect.isPending || leaving} onClick={signIn}>
            {connection ? 'Reconnect' : 'Connect Google Calendar'}
          </Button>
        )}
        {connection && (
          <Button type="button" size="small" variant="secondary" disabled={busy} onClick={() => setConfirming(true)}>Disconnect</Button>
        )}
        {available && unsaved && <Text size="small" className="text-ui-fg-subtle">Save or discard your availability changes before signing in.</Text>}
      </div>
      <Prompt open={confirming} onOpenChange={setConfirming}>
        <Prompt.Content>
          <Prompt.Header>
            <Prompt.Title>Disconnect Google Calendar?</Prompt.Title>
            <Prompt.Description>
              This removes your sign-in from this store and turns calendar checks off. Busy events will no longer block arrival times or acceptance. Existing bookings are not changed.
            </Prompt.Description>
          </Prompt.Header>
          <div className="px-6 pt-4">
            <Text size="small" className="text-ui-fg-subtle">
              It does not remove the app’s access from your Google account. You can do that in{' '}
              <a href={GOOGLE_ACCESS} target="_blank" rel="noreferrer noopener" className="text-ui-fg-interactive underline">your Google account settings</a>,
              but it also disconnects any other store of ours that uses the same Google account.
            </Text>
          </div>
          <Prompt.Footer>
            <Prompt.Cancel>Keep Connected</Prompt.Cancel>
            <Prompt.Action onClick={() => run(() => disconnect.mutateAsync({ expectedGeneration: generation, expectedRevision: revision }))}>Disconnect</Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
    </Container>
  );
}
