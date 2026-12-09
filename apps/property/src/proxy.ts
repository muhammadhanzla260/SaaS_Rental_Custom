/** The property app's proxy: the shared checks of @rental/edge/proxy with this app's routes. */
import { createProxy } from '@rental/edge/proxy';
import { propertyProxyConfig } from './routes';

export const proxy = createProxy(propertyProxyConfig);

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
