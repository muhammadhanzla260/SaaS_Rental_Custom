import { OrgError } from '@rental/platform';
import { receiveProcessorWebhook } from '@rental/property/server';
import { ZodError } from 'zod';
import { db } from '@/server/db';
import { reportError } from '@rental/platform';

export const dynamic = 'force-dynamic';

const PROVIDERS = new Set(['test', 'stripe']);
const MAX_BODY = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Rent processor webhooks, one address per workspace. The signature is checked with that workspace's
 * own secret before the body is trusted; applying an event twice changes nothing.
 */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string; tenant: string }> }) {
  const { provider, tenant } = await params;
  if (!PROVIDERS.has(provider) || !UUID.test(tenant)) return new Response('Not found', { status: 404 });
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY) return new Response('Too large', { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return new Response('Too large', { status: 413 });
  const signature = request.headers.get(provider === 'stripe' ? 'stripe-signature' : 'x-signature') ?? '';
  try {
    const r = await receiveProcessorWebhook(db, tenant, provider, raw, signature);
    return Response.json({ received: true, status: r.status });
  } catch (e) {
    if (e instanceof OrgError) return new Response(e.message, { status: e.code === 'forbidden' ? 401 : e.code === 'not_found' ? 404 : 400 });
    if (e instanceof ZodError || e instanceof SyntaxError) return new Response('Bad event', { status: 400 });
    reportError(e, { routeType: 'webhook', requestId: request.headers.get('x-request-id') });
    return new Response('Error', { status: 500 });
  }
}
