import { defineRouteConfig } from '@medusajs/admin-sdk';
import { Button, Container, Heading, Text } from '@medusajs/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

type Status = {
  enabled: boolean; mode?: 'test' | 'live'; account?: string; pinned?: boolean;
  kind?: 'standard' | 'express'; charges?: boolean; payouts?: boolean; expressPending?: boolean;
};

async function request<T>(path = ''): Promise<T> {
  const response = await fetch('/admin/stripe-connect' + path, {
    method: path ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    ...(path ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
  });
  if (!response.ok) throw new Error('Could not verify Stripe setup.');
  return response.json();
}

export default function StripeSetup() {
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ['stripe-connect'], queryFn: () => request<Status>(), retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(() => new URLSearchParams(window.location.search).get('result') === 'failed');
  async function start(path: string) {
    setBusy(true);
    try {
      const { url } = await request<{ url: string }>(path);
      if (new URL(url).origin !== 'https://connect.stripe.com') throw new Error();
      window.location.assign(url);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return (
    <Container className="space-y-4">
      <Heading>Stripe Connect</Heading>
      {(isError || failed) && <Text role="alert">Stripe setup could not be verified. Refresh or contact your operator.</Text>}
      {isFetching && <Text>Checking account…</Text>}
      {data && !isError && !data.enabled && <Text>Stripe onboarding is disabled for this store.</Text>}
      {data?.enabled && !isError && (
        <>
          <Text weight="plus">{data.mode === 'live' ? 'Live Stripe account' : 'Stripe sandbox'}</Text>
          {data.account ? (
            <>
              <Text>{data.kind === 'standard' ? 'Standard' : 'Express'}: {data.account}</Text>
              <Text>Charges: {data.charges ? 'enabled' : 'not enabled'}. Payouts: {data.payouts ? 'enabled' : 'not enabled'}.</Text>
              <Text>{data.pinned ? 'Destination configured. Ticket sales are opened separately for each booking.' :
                'Waiting for the operator to verify this account and configure it for payments.'}</Text>
            </>
          ) : <Text>Connect an existing Standard account or set up a US Express account. Neither action opens sales.</Text>}
          <div className="flex flex-wrap gap-2">
            {!data.account && !data.expressPending && <Button disabled={busy} onClick={() => start('/oauth/start')}>Connect existing account</Button>}
            {(!data.account || (data.kind === 'express' && (!data.charges || !data.payouts))) && (
              <Button disabled={busy} variant="secondary" onClick={() => start('/account-link')}>
                {data.account || data.expressPending ? 'Continue Express setup' : 'Create US Express account'}
              </Button>
            )}
          </div>
        </>
      )}
      <Button variant="transparent" disabled={isFetching || busy} onClick={() => { setFailed(false); void refetch(); }}>Refresh status</Button>
    </Container>
  );
}
export const config = defineRouteConfig({ label: 'Stripe Connect' });
