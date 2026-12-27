import { TextDecoder, TextEncoder } from 'util';

Object.assign(globalThis, { TextDecoder, TextEncoder });
const { createMemoryRouter, RouterProvider } = require('react-router');
const { render, screen, fireEvent } = require('@testing-library/react');
const { StorefrontProvider } = require('@app/providers/storefront-provider');
const { EventProductDetails } = require('../EventProductDetails');

function renderEvent(charges: 'none' | 'initial' | 'additional' = 'none') {
  const product = {
    id: 'prod_dinner',
    title: 'Dinner',
    description: 'Private chef event for Guest on 12/29/2026 at 17:00. Event type: Plated Dinner. Location: Test Lane.',
    variants: [
      {
        sku: 'EVENT-dinner-2026-12-29-plated_dinner',
        inventory_quantity: 8,
        manage_inventory: true,
        calculated_price: { original_amount: 95 },
      },
    ],
  };
  const chefEvent = {
    id: 'dinner',
    eventType: 'plated_dinner',
    paymentSummary: {
      minimumInitialTicketQuantity: 4,
      minimumTicketsRequiredWithPendingCharges: charges === 'initial',
      pendingCharges: charges === 'none' ? [] : [{ id: 'travel', name: 'Travel', amount: 2500 }],
      dueNowMinimumTotal: charges === 'initial' ? 40500 : 2500,
    },
  };
  const chef = { displayName: 'Chef Juniper', portrait: '/chef.jpg', tagline: 'Local chef', bio: { short: 'About' } };
  const router = createMemoryRouter(
    [
      {
        id: 'root',
        path: '/',
        element: (
          <StorefrontProvider data={{}}>
            <EventProductDetails product={product} chefEvent={chefEvent} />
          </StorefrontProvider>
        ),
      },
    ],
    { hydrationData: { loaderData: { root: { siteDetails: { chef } } } } },
  );
  render(<RouterProvider router={router} />);
  return screen.getByRole('combobox', { name: 'Quantity' }) as HTMLSelectElement;
}

test('event details stay separate from the location and selected tickets reach the cart form', () => {
  const quantity = renderEvent();
  expect(screen.getByText('Chef Juniper')).toBeTruthy();
  expect(screen.getByText('12/29/2026')).toBeTruthy();
  expect(screen.getByText('17:00')).toBeTruthy();
  expect(screen.getByText('Plated Dinner')).toBeTruthy();
  expect(screen.queryByText(/Test Lane/)).toBeNull();
  expect(screen.getByText('8 remaining')).toBeTruthy();
  expect(screen.queryByText(/Due Now/i)).toBeNull();
  expect(quantity.options.length).toBe(8);
  expect(quantity.options[0].label).toBe('1 Ticket');
  expect(quantity.options[3].label).toBe('4 Tickets');
  fireEvent.change(quantity, { target: { value: '4' } });
  const button = screen.getByRole('button', { name: 'Purchase Tickets' });
  expect(button.form.getAttribute('action')).toBe('/api/events/dinner/initialize-cart');
  expect(new FormData(button.form).get('quantity')).toBe('4');
});

test('first checkout shows the ticket minimum and the server-provided amount including charges', () => {
  const quantity = renderEvent('initial');
  expect(quantity.value).toBe('4');
  expect(quantity.options[0].value).toBe('4');
  expect(screen.getByText('Minimum Tickets Due Now')).toBeTruthy();
  expect(screen.getByText('Travel')).toBeTruthy();
  expect(screen.getByText('$25.00')).toBeTruthy();
  expect(screen.getByText('$405.00')).toBeTruthy();
});

test('subsequent charges do not show a new deposit minimum', () => {
  const quantity = renderEvent('additional');
  expect(quantity.value).toBe('1');
  expect(screen.queryByText('Minimum Tickets Due Now')).toBeNull();
  expect(screen.getByText('Due now (additional charges)')).toBeTruthy();
  expect(screen.getAllByText('$25.00')).toHaveLength(2);
});
