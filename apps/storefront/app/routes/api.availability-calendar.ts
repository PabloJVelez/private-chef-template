import type { LoaderFunctionArgs } from 'react-router';
import { isMedusaTransportError, medusaFetch } from '@libs/util/server/medusa-transport.server';
export async function loader({ request, context }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const params = new URLSearchParams({ experience_id: url.searchParams.get('experience_id') || '' });
  if (url.searchParams.get('month')) params.set('month', url.searchParams.get('month')!);
  try {
    const response = await medusaFetch(context, `/store/availability/calendar?${params}`, { signal: AbortSignal.timeout(20000) });
    return Response.json(await response.json(), { status: response.status, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (isMedusaTransportError(error)) {
      return Response.json({ message: 'This store is not available right now.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    return Response.json(
      { message: 'The calendar could not be checked. Please retry.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
