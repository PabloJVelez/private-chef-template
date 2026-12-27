/** @jest-environment node */
/** A time the guest chose that the chef has since booked (an accepted request): the guest is told to choose another. */
jest.mock('@libs/util/server/medusa-transport.server', () => ({ medusaFetch: jest.fn(), isMedusaTransportError: () => false }));
// no hoisting in this transform: load after the mock
const { medusaFetch } = require('@libs/util/server/medusa-transport.server');
const { ChefEventSelectionError, createChefEventRequest } = require('@libs/util/server/data/chef-events.server');

const answer = (status: number, body: unknown) => (medusaFetch as jest.Mock).mockResolvedValue({ ok: status < 300, status, statusText: '', json: async () => body });

it('time_unavailable is a choose-another-time message, not a failure', async () => {
  answer(400, { code: 'time_unavailable', message: 'That arrival time is no longer available. Please choose another time.' });
  const sent = createChefEventRequest({}, {} as never);
  await expect(sent).rejects.toBeInstanceOf(ChefEventSelectionError);
  await expect(sent).rejects.toThrow('That time is no longer available. Return to Schedule, choose an available time and try again.');
});

it('another 400 without a known code stays a failure', async () => {
  answer(400, { message: 'Something else' });
  await expect(createChefEventRequest({}, {} as never)).rejects.not.toBeInstanceOf(ChefEventSelectionError);
});
