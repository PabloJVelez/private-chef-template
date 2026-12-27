/**
 * How the storefront's server reaches Medusa, chosen per request (two-chef pilot).
 *
 * - On Cloudflare Workers (workers/app.ts), every request's load context carries a transport built from that
 *   Worker's own `CHEF_API` service binding and `MEDUSA_PUBLISHABLE_KEY`. There is no fallback to a public URL and
 *   no global that switches tenant: a missing binding or key is a configuration error (503) and nothing is sent.
 * - Under the existing Node server (react-router-serve) there is no Workers context, and calls use the configured
 *   URL exactly as before the pilot.
 *
 * The Medusa JS SDK cannot use a service binding (@medusajs/js-sdk 2.22.6 has no fetch option and calls the global
 * fetch), so pilot pages call Medusa through this module, not the SDK.
 */
import { baseMedusaConfig } from './client.server';

export interface MedusaTransport {
  readonly kind: 'service-binding' | 'node-url';
  /** `path` starts with `/store/...`; the publishable key header is added here. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

/** The storefront cannot reach its own Medusa API as configured. Shown to the customer as a 503. */
export class MedusaTransportError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = 'MedusaTransportError';
  }
}

/**
 * True for a MedusaTransportError from any copy of this module: the Worker entry (workers/app.ts) and the server
 * build each bundle their own, so `instanceof` would miss errors thrown by the other copy.
 */
export const isMedusaTransportError = (error: unknown): error is MedusaTransportError =>
  error instanceof Error && error.name === 'MedusaTransportError';

interface ServiceBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

const isWorkersRuntime = () => typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';

/** The API refused this storefront's key: a wrong binding or key, never something the customer can fix. */
async function rejectForeignKey(res: Response): Promise<Response> {
  if (res.status !== 400 && res.status !== 401) return res;
  const body = await res.clone().text();
  if (res.status === 401 || /publishable key/i.test(body)) {
    throw new MedusaTransportError(`The store API rejected this storefront's key (HTTP ${res.status}). Check its CHEF_API binding and MEDUSA_PUBLISHABLE_KEY.`);
  }
  return res;
}

const withKey = (init: RequestInit | undefined, key: string) => {
  const headers = new Headers(init?.headers);
  headers.set('x-publishable-api-key', key);
  if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  return { ...init, headers };
};

/** Built once per request by workers/app.ts from that Worker's env. */
export function createServiceBindingTransport(env: { CHEF_API?: unknown; MEDUSA_PUBLISHABLE_KEY?: unknown }): MedusaTransport {
  const binding = env.CHEF_API as ServiceBinding | undefined;
  const key = typeof env.MEDUSA_PUBLISHABLE_KEY === 'string' ? env.MEDUSA_PUBLISHABLE_KEY : '';
  return {
    kind: 'service-binding',
    async fetch(path, init) {
      if (!binding || typeof binding.fetch !== 'function') {
        throw new MedusaTransportError('This storefront is not configured: it has no CHEF_API service binding.');
      }
      if (!key) throw new MedusaTransportError('This storefront is not configured: it has no MEDUSA_PUBLISHABLE_KEY.');
      // The host is only a label: a service binding never leaves Cloudflare and ignores it.
      const res = await binding.fetch(new Request(`https://chef-api.internal${path}`, withKey(init, key)));
      return rejectForeignKey(res);
    },
  };
}

const nodeTransport: MedusaTransport = {
  kind: 'node-url',
  async fetch(path, init) {
    return fetch(`${baseMedusaConfig.baseUrl}${path}`, withKey(init, baseMedusaConfig.publishableKey || ''));
  },
};

/** The transport for this request: its Workers context's, or the Node server's configured URL. */
export function getMedusaTransport(context: unknown): MedusaTransport {
  const transport = (context as { medusaTransport?: MedusaTransport } | undefined)?.medusaTransport;
  if (transport) return transport;
  if (isWorkersRuntime()) {
    throw new MedusaTransportError('This storefront is not configured: its Worker entry provided no Medusa transport.');
  }
  return nodeTransport;
}

export const medusaFetch = (context: unknown, path: string, init?: RequestInit) => getMedusaTransport(context).fetch(path, init);
