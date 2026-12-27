/**
 * Server render entry for the Cloudflare Workers build only (vite.workers.config.ts aliases app/entry.server.tsx to
 * this file). Web streams instead of Node streams; the Node server keeps app/entry.server.tsx unchanged.
 * Sentry is not initialised on Workers in the pilot.
 */
import { isbot } from 'isbot';
import { renderToReadableStream } from 'react-dom/server.browser';
import type { EntryContext } from 'react-router';
import { ServerRouter } from 'react-router';

const ABORT_DELAY = 5000;

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  reactRouterContext: EntryContext,
) {
  let statusCode = responseStatusCode;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ABORT_DELAY);
  try {
    const body = await renderToReadableStream(<ServerRouter context={reactRouterContext} url={request.url} />, {
      signal: controller.signal,
      onError(error: unknown) {
        console.error(error);
        statusCode = 500;
      },
    });
    if (isbot(request.headers.get('user-agent'))) await body.allReady;
    responseHeaders.set('Content-Type', 'text/html');
    return new Response(body, { headers: responseHeaders, status: statusCode });
  } finally {
    clearTimeout(timeout);
  }
}
