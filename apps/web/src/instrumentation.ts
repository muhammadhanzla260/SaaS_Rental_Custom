import type { Instrumentation } from 'next';

/**
 * Server errors that Next.js captures (rendering, route handlers, server actions, proxy) are reported
 * with the request id from proxy.ts. The query string is dropped: quote and reset links carry tokens.
 */
/** A browser that closed the connection mid-request: not an error of ours (QA AC-12). */
function isClientAbort(err: unknown): boolean {
  const e = err as { message?: string; code?: string } | null;
  return !!e && (e.message === 'aborted' || e.code === 'ECONNRESET' || e.code === 'ERR_STREAM_PREMATURE_CLOSE');
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // Client aborts reach Node as uncaught 'aborted' errors: drop those quietly; anything else keeps the
  // default behaviour (logged, then the process exits so the host restarts it).
  process.on('uncaughtException', (err) => {
    if (isClientAbort(err)) return;
    console.error('uncaughtException', err);
    process.exit(1);
  });
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (isClientAbort(err)) return;
  const { reportError } = await import('@rental/platform');
  const { scrubPath } = await import('@rental/kernel/observability');
  const header = request.headers['x-request-id'];
  const digest = typeof err === 'object' && err !== null && 'digest' in err ? String((err as { digest: unknown }).digest) : undefined;
  const reference = reportError(err, {
    requestId: Array.isArray(header) ? header[0] : header,
    path: scrubPath(request.path),
    method: request.method,
    routeType: context.routeType,
    routePath: context.routePath,
    digest,
  });
  // Platform activity log: who hit it, in which workspace (the path keeps its query; cleanPath blanks secrets).
  const { logServerError } = await import('./server/error-activity');
  await logServerError({
    headers: request.headers, path: request.path, method: request.method, routeType: context.routeType, routePath: context.routePath, reference, digest,
    message: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
  });
};
