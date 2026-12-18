/**
 * Cloudflare Workers entry for the chef storefront (two-chef local pilot). One Worker per chef: its own CHEF_API
 * service binding (that chef's API Worker), MEDUSA_PUBLISHABLE_KEY and branding variables.
 *
 * Each request gets a load context with a Medusa transport built from this Worker's env. Nothing here is global or
 * shared between requests, and nothing falls back to a public URL (libs/util/server/medusa-transport.server.ts).
 */
import { createRequestHandler, type ServerBuild } from 'react-router';
import { createServiceBindingTransport } from '../libs/util/server/medusa-transport.server';
// @ts-ignore generated at build time by `react-router build --config vite.workers.config.ts` (absent before a build)
import * as serverBuild from '../build-workers/server/index.js';

const handler = createRequestHandler(serverBuild as unknown as ServerBuild, 'production');

export interface StorefrontWorkerEnv {
  CHEF_API?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  MEDUSA_PUBLISHABLE_KEY?: string;
  [key: string]: unknown;
}

export default {
  async fetch(request: Request, env: StorefrontWorkerEnv): Promise<Response> {
    return handler(request, { medusaTransport: createServiceBindingTransport(env), cloudflare: { env } } as never);
  },
};
