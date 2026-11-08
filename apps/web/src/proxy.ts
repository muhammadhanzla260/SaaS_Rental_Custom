import { NextResponse, type NextRequest } from 'next/server';

/**
 * Passes the requested page to server code (pages cannot read their own URL), so a signed-out
 * visitor is sent back to that exact page after signing in, not to the workspace home (QA R-01).
 * Nothing else: no auth, no redirects.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set('x-rh-path', request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only: not API routes, build files or static files.
  matcher: ['/((?!api/|_next/|.*\\..*).*)'],
};
