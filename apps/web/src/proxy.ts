/**
 * The events app's proxy (Next 16 "proxy", formerly middleware). The checks live in @rental/edge/proxy
 * and are the same in every app; the events routes are in src/routes.ts.
 */
import { createProxy } from '@rental/edge/proxy';
import { eventsProxyConfig } from './routes';

export const proxy = createProxy(eventsProxyConfig);

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
