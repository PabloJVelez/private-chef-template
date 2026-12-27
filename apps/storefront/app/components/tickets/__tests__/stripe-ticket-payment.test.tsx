import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const submit = jest.fn();
const confirmPayment = jest.fn();
const elements = { submit };
const client = { confirmPayment };
const load = jest.fn();
jest.mock('@stripe/stripe-js/pure', () => ({ loadStripe: (...args: unknown[]) => load(...args) }));
jest.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ExpressCheckoutElement: ({ onConfirm }: { onConfirm: () => void }) => <button type="button" onClick={onConfirm}>Wallet</button>,
  PaymentElement: ({ onReady }: { onReady: () => void }) => <button type="button" onClick={onReady}>Ready</button>,
  useStripe: () => client,
  useElements: () => elements,
}));

// This workspace's SWC transform does not hoist jest.mock above static imports.
const StripeTicketPayment: typeof import('../StripeTicketPayment').default = require('../StripeTicketPayment').default;

function mount() {
  const hold = {
    publicKey: 'pk_test_browser', account: 'acct_onlyForTests', clientSecret: 'local', mode: 'test' as const,
    expiresAt: new Date(Date.now() + 120000).toISOString(), cartId: 'cart_test', amount: 29000, currency: 'usd',
  };
  const check = jest.fn();
  render(<StripeTicketPayment hold={hold} busy={false} setConfirming={jest.fn()} amount="$290.00" onCheck={check} />);
  return check;
}
beforeEach(() => {
  jest.resetAllMocks();
  load.mockResolvedValue(client);
  submit.mockResolvedValue({});
});

it('loads the connected account and waits for the server even if confirmation is lost', async () => {
  confirmPayment.mockRejectedValue(new Error('response lost'));
  const check = mount();
  expect(load).toHaveBeenCalledWith('pk_test_browser', { stripeAccount: 'acct_onlyForTests' });
  fireEvent.click(screen.getByText('Ready'));
  const pay = screen.getByText('Pay $290.00');
  fireEvent.click(pay);
  fireEvent.click(pay);
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  expect(confirmPayment).toHaveBeenCalledTimes(1);
  expect(confirmPayment).toHaveBeenCalledWith({ elements, redirect: 'if_required' });
  expect(screen.queryByText('Paid')).toBeNull();
});

it('allows a retry for an explicit decline and checks the same payment after wallet confirmation', async () => {
  confirmPayment.mockResolvedValueOnce({ error: { type: 'card_error', message: 'Card declined' } }).mockResolvedValueOnce({});
  const check = mount();
  fireEvent.click(screen.getByText('Ready'));
  fireEvent.click(screen.getByText('Pay $290.00'));
  await screen.findByText('Card declined');
  expect(check).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Wallet'));
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  expect(confirmPayment).toHaveBeenCalledTimes(2);
});

it('does not confirm a form that Stripe could not validate', async () => {
  submit.mockResolvedValue({ error: { message: 'Incomplete details' } });
  const check = mount();
  fireEvent.click(screen.getByText('Ready'));
  fireEvent.click(screen.getByText('Pay $290.00'));
  await screen.findByText('Incomplete details');
  expect(confirmPayment).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
});
