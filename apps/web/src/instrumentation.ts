import type { Instrumentation } from 'next';

/**
 * Server errors that Next.js captures (rendering, route handlers, server actions, proxy) are reported
 * with the request id from proxy.ts. The query string is dropped: quote and reset links carry tokens.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { reportError } = await import('./server/log');
  const { scrubPath } = await import('@rental/core/observability');
  const header = request.headers['x-request-id'];
  reportError(err, {
    requestId: Array.isArray(header) ? header[0] : header,
    path: scrubPath(request.path),
    method: request.method,
    routeType: context.routeType,
    routePath: context.routePath,
    digest: typeof err === 'object' && err !== null && 'digest' in err ? String((err as { digest: unknown }).digest) : undefined,
  });
};
