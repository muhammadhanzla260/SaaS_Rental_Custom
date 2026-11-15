import { getTenantContext } from '@/server/context';
import { subscribeLive } from '@/server/live';

export const dynamic = 'force-dynamic';

/**
 * Server-sent events for one workspace: members only (the same check as every workspace page), event
 * names only. A heartbeat every 20 s keeps proxies from closing the stream.
 */
export async function GET(request: Request) {
  const slug = new URL(request.url).searchParams.get('ws') ?? '';
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) return new Response('Not found', { status: 404 });
  const ctx = await getTenantContext(slug);
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    async start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      send('retry: 3000\n\n');
      const off = await subscribeLive(ctx.tenant.id, (e) => send(`event: change\ndata: ${JSON.stringify(e)}\n\n`));
      const beat = setInterval(() => send(': keep-alive\n\n'), 20_000);
      cleanup = () => {
        clearInterval(beat);
        off();
      };
      request.signal.addEventListener('abort', () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
}
