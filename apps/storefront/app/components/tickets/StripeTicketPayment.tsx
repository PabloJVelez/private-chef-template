import { Elements, ExpressCheckoutElement, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js/pure';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { StripeHold } from '@libs/util/server/data/ticket-checkout.server';
import { Button } from '@app/components/common/buttons/Button';
import { ticketActionClass } from './TicketSummary';

type Props = { hold: StripeHold; amount: string; busy: boolean; setConfirming: (value: boolean) => void; onCheck: () => void };

/** As in StripeElementsProvider, direct charges must load on the connected account, never the platform. */
export default function StripeTicketPayment(props: Props) {
  const { account, publicKey, clientSecret } = props.hold;
  const client = useMemo(() => loadStripe(publicKey, { stripeAccount: account }).catch(() => null), [publicKey, account]);
  const [failed, setFailed] = useState(false);
  useEffect(() => { void client.then((stripe) => { if (!stripe) setFailed(true); }); }, [client]);
  if (failed) return <p role="alert">Stripe could not load. Reload the page to retry this hold.</p>;
  return (
    <Elements stripe={client} options={{ clientSecret }}>
      <Confirm {...props} />
    </Elements>
  );
}

function Confirm({ hold, amount, busy, setConfirming, onCheck }: Props) {
  const stripe = useStripe();
  const elements = useElements();
  const started = useRef(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(hold.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [hold.expiresAt]);

  async function confirm() {
    if (!stripe || !elements || busy || started.current || Date.now() >= Date.parse(hold.expiresAt)) return;
    started.current = true;
    setConfirming(true);
    setError('');
    try {
      const validation = await elements.submit();
      if (validation.error) {
        setError(validation.error.message || 'Check your payment details.');
        started.current = false;
        return;
      }
      // Card and wallet payments only. Keep the client secret out of return URLs.
      const result = await stripe.confirmPayment({ elements, redirect: 'if_required' });
      if (result.error && ['card_error', 'validation_error'].includes(result.error.type)) {
        setError(result.error.message || 'Check your card details.');
        started.current = false;
        return;
      }
    } catch {
      // A lost response is not a decline. Never ask for a second charge on an unknown result.
    } finally {
      setConfirming(false);
    }
    setReady(false);
    setError('Checking payment. If this takes a while, use Check payment before retrying.');
    onCheck();
  }

  if (expired) return <p role="status">The seat hold has expired. Check payment to see its final status.</p>;
  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
      <ExpressCheckoutElement onConfirm={() => void confirm()} />
      <PaymentElement onReady={() => setReady(true)} onLoadError={() => setError('Stripe could not load. Reload to retry.')} />
      {error && <p role="status">{error}</p>}
      <Button type="submit" variant="primary" size="lg" className={ticketActionClass} disabled={busy || !stripe || !ready || started.current}>
        Pay {amount}
      </Button>
    </form>
  );
}
