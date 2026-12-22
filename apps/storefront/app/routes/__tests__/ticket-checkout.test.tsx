/** @jest-environment node */
/** The unlisted ticket page: 404 when closed, a key before anything is sent, and answers that never invite a second payment. */
jest.mock('@libs/util/server/medusa-transport.server', () => ({ medusaFetch: jest.fn(), isMedusaTransportError: () => false }));
// no hoisting in this transform: load after the mock
const { medusaFetch } = require('@libs/util/server/medusa-transport.server');
const { loader, action } = require('../tickets.$eventId');

const offer = { eventId: 'ev_1', eventType: 'dinner', start: '2027-01-16T00:00:00.000Z', timeZone: null, currency: 'usd', seats: { total: 2, left: 2 }, unitCents: 100, holdMinutes: 15, simulated: true, quotes: [{ seats: 1, totalCents: 100 }] };
const checkout = { id: 'cart_ticket_x', eventId: 'ev_1', state: 'awaiting_payment', ordered: false };
const answers = (routes: Record<string, [number, unknown]>) =>
  (medusaFetch as jest.Mock).mockReset().mockImplementation(async (_: unknown, path: string, init?: RequestInit) => {
    const [status, body] = routes[`${init?.method ?? 'GET'} ${path.split('?')[0]}`] ?? [404, {}];
    return { ok: status < 300, status, json: async () => body };
  });
const url = 'https://shop.test/tickets/ev_1';
const get = (cookie = '') => loader({ request: new Request(url, { headers: { cookie } }), context: {}, params: { eventId: 'ev_1' } });
const post = (fields: Record<string, string>, cookie = '') =>
  action({ request: new Request(url, { method: 'POST', headers: { cookie }, body: new URLSearchParams(fields) }), context: {}, params: { eventId: 'ev_1' } });
const cookieOf = (init: any) => new Headers(init.headers).get('set-cookie')!;

it('is a 404 when the store sells nothing', async () => {
  answers({});
  await expect(get()).rejects.toMatchObject({ status: 404 });
});

it('gives the browser its key before it sends anything, reaching the router\'s data requests too', async () => {
  answers({ 'GET /store/ticket-sales/ev_1': [200, { offer }] });
  const { data, init } = await get();
  expect(cookieOf(init)).toMatch(/^ticket_ev_1=.*Path=\/tickets; HttpOnly; Secure; SameSite=Lax/);
  expect(new Headers(init.headers).get('cache-control')).toBe('no-store');
  const again = await get(cookieOf(init).split(';')[0]);
  expect(again.data.requestKey).toBe(data.requestKey);
});

it('after a lost answer the same key finds the checkout, and a released one gets a new key', async () => {
  answers({ 'GET /store/ticket-sales/ev_1': [200, { offer }] });
  const { data, init } = await get();
  const cookie = cookieOf(init).split(';')[0];
  answers({ 'GET /store/ticket-checkouts': [200, { checkout }] });
  expect((await get(cookie)).data).toMatchObject({ offer: null, checkout, requestKey: data.requestKey });
  answers({ 'GET /store/ticket-checkouts': [200, { checkout: { ...checkout, state: 'released' } }], 'GET /store/ticket-sales/ev_1': [200, { offer }] });
  expect((await get(cookie)).data.requestKey).not.toBe(data.requestKey);
});

it('sends the total that was shown; a refusal is shown, and an unknown result says it is safe to try again', async () => {
  const fields = { intent: 'start', seats: '1', 'total-1': '100', email: 'a@guest.test', requestKey: 'k' };
  answers({ 'POST /store/ticket-checkouts': [409, { message: 'The tickets left or their price changed.' }] });
  expect(await post(fields)).toMatchObject({ data: { error: 'The tickets left or their price changed.' }, init: { status: 409 } });
  expect(JSON.parse((medusaFetch as jest.Mock).mock.calls[0][2].body)).toEqual({ eventId: 'ev_1', seats: 1, expectedTotalCents: 100, email: 'a@guest.test', requestKey: 'k' });
  answers({ 'POST /store/ticket-checkouts': [500, {}] });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(await post(fields)).toMatchObject({ data: { error: expect.stringMatching(/never charged or booked twice/) }, init: { status: 502 } });
});

export {};
