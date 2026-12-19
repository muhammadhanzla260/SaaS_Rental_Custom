import { GatewayError, handleWebhook, WebhookError } from '@rental/payments';
import { db } from '@/server/db';
import { reportError } from '@rental/platform';

export const dynamic = 'force-dynamic';

const PROVIDERS = new Set(['test']);
const MAX_BODY = 64 * 1024;

/**
 * Payment gateway webhooks (C3). The signature is checked against the raw body before anything is
 * parsed; each event is stored once, so a replay is answered 200 and changes nothing.
 * Secrets: WEBHOOK_SECRET_<PROVIDER> (e.g. WEBHOOK_SECRET_TEST).
 */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!PROVIDERS.has(provider)) return new Response('Unknown provider', { status: 404 });
  const secret = process.env[`WEBHOOK_SECRET_${provider.toUpperCase()}`];
  if (!secret) return new Response('Webhook not configured', { status: 503 });
  // Refuse by the declared size before reading anything (QA AC-08); the read below is still capped.
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY) return new Response('Too large', { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return new Response('Too large', { status: 413 });
  const headers = Object.fromEntries(request.headers.entries());
  try {
    const r = await handleWebhook(db, provider, raw, headers, secret);
    return Response.json({ received: true, duplicate: r.duplicate, result: r.result });
  } catch (e) {
    if (e instanceof WebhookError || e instanceof GatewayError || e instanceof SyntaxError) return new Response(e.message, { status: 400 });
    reportError(e, { routeType: 'webhook', requestId: request.headers.get('x-request-id') });
    return new Response('Error', { status: 500 });
  }
}
