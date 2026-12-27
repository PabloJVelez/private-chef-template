/** @jest-environment node */
export {};

jest.mock('@libs/util/server/client.server', () => ({
  baseMedusaConfig: { baseUrl: 'https://legacy.example.test', publishableKey: 'node-key' },
}));

// The SWC test transform does not hoist Jest mocks. Load the transport after the client stub.
const { createServiceBindingTransport, medusaFetch } = jest.requireActual<
  typeof import('@libs/util/server/medusa-transport.server')
>('@libs/util/server/medusa-transport.server');

// The template ships one storefront for two runtimes. Never let a binding error
// send a guest's request to the server configured for a different store.
describe('Medusa storefront transport', () => {
  const network = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('Unexpected public request');
  });

  afterEach(() => { network.mockClear(); });
  afterAll(() => network.mockRestore());

  test('Node sends the booking to its configured API with its own key', async () => {
    network.mockResolvedValueOnce(Response.json({ ok: true }));
    const body = JSON.stringify({ partySize: 4 });
    await medusaFetch({}, '/store/chef-events', { method: 'POST', body });
    expect(network).toHaveBeenCalledTimes(1);
    const [url, init] = network.mock.calls[0];
    expect(url).toBe('https://legacy.example.test/store/chef-events');
    expect(init).toMatchObject({ method: 'POST', body });
    expect(new Headers(init?.headers).get('x-publishable-api-key')).toBe('node-key');
  });

  test('simultaneous stores use their own binding and replace any incoming key', async () => {
    const calls = ['a', 'b'].map((name) => {
      const binding = {
        fetch: async (req: Request) => Response.json([name, req.headers.get('x-publishable-api-key')]),
      };
      const medusaTransport = createServiceBindingTransport({ CHEF_API: binding, MEDUSA_PUBLISHABLE_KEY: name });
      return medusaFetch({ medusaTransport }, '/store/menus', {
        headers: { 'x-publishable-api-key': 'other' },
      }).then((res) => res.json());
    });
    expect(await Promise.all(calls)).toEqual([['a', 'a'], ['b', 'b']]);
    expect(network).not.toHaveBeenCalled();
  });

  test.each([
    ['binding missing', { MEDUSA_PUBLISHABLE_KEY: 'a' }],
    ['key missing', { CHEF_API: { fetch: async () => Response.json({}) } }],
    ['key rejected', { CHEF_API: { fetch: async () => new Response(null, { status: 401 }) }, MEDUSA_PUBLISHABLE_KEY: 'a' }],
  ] as const)('%s: fail closed rather than contacting the Node server', async (_reason, env) => {
    const medusaTransport = createServiceBindingTransport(env);
    await expect(medusaFetch({ medusaTransport }, '/store/menus')).rejects.toMatchObject({ status: 503 });
    expect(network).not.toHaveBeenCalled();
  });

  test('a Worker without a load context cannot silently become a Node server', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Cloudflare-Workers' } });
    try {
      await expect(async () => medusaFetch(undefined, '/store/menus')).rejects.toMatchObject({ status: 503 });
      expect(network).not.toHaveBeenCalled();
    } finally {
      if (previous) Object.defineProperty(globalThis, 'navigator', previous);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });
});
