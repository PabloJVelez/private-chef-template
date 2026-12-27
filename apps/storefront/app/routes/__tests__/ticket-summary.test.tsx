import { TextDecoder, TextEncoder } from 'util';

Object.assign(globalThis, { TextDecoder, TextEncoder });
const { createMemoryRouter, RouterProvider } = require('react-router');
const { render, screen, fireEvent, within } = require('@testing-library/react');
jest.mock('@libs/util/server/medusa-transport.server', () => ({}));
const TicketsPage = require('../tickets.$eventId').default;

test('after release the previous amount stays separate from the current quote', () => {
  const event = { eventType: 'dinner', start: '2027-01-16T00:00:00.000Z', currency: 'usd' };
  const data = {
    checkout: { ...event, state: 'released', seats: 4, totalCents: 38000 },
    offer: {
      ...event, seats: { total: 8, left: 8 }, unitCents: 9500, holdMinutes: 15,
      quotes: [{ seats: 1, totalCents: 9500 }, { seats: 2, totalCents: 19000 }],
    },
    requestKey: 'new-attempt',
  };
  const router = createMemoryRouter([{ id: 'tickets', path: '/', element: <TicketsPage /> }], {
    hydrationData: { loaderData: { tickets: data } },
  });
  render(<RouterProvider router={router} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Seats' }), { target: { value: '2' } });
  const released = screen.getByRole('region', { name: 'Released seats' });
  const current = screen.getByRole('region', { name: 'Current quote' });
  expect(within(released).getByText('$380.00')).toBeTruthy();
  expect(within(current).getByText('$190.00')).toBeTruthy();
});
