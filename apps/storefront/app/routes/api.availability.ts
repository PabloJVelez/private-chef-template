import type { LoaderFunctionArgs } from 'react-router';
import { isMedusaTransportError, medusaFetch } from '@libs/util/server/medusa-transport.server';
export async function loader({ request, context }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const params = new URLSearchParams({
    date: url.searchParams.get('date') || '',
    experience_id: url.searchParams.get('experience_id') || '',
  });
  try {
    const response = await medusaFetch(context, `/store/availability?${params}`, { signal: AbortSignal.timeout(15000) });
    return Response.json(await response.json(), { status: response.status, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (isMedusaTransportError(error)) {
      return Response.json({ message: 'This store is not available right now.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    return Response.json({ message: 'Availability is temporarily unavailable. Please try again.' }, { status: 503 });
  }
}
