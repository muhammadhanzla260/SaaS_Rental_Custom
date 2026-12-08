import { RESERVED_SLUGS, SLUG_RE } from '@rental/kernel';
import { checkRoutes } from '@rental/edge/proxy';
import { describe, expect, it } from 'vitest';
import { eventsProxyConfig } from './routes';

describe('events routes', () => {
  it('pass the proxy route check (no route can be a workspace address)', () => {
    expect(() => checkRoutes(eventsProxyConfig)).not.toThrow();
  });

  it('cover every top-level folder of src/app that is not a workspace page', async () => {
    const { readdirSync } = await import('node:fs');
    // Route groups ("(auth)") add no URL segment: their folders are top-level routes too.
    const segments = (dir: URL): string[] =>
      readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('[') && !d.name.startsWith('_'))
        .flatMap((d) => (d.name.startsWith('(') ? segments(new URL(`${d.name}/`, dir)) : [d.name]));
    const dirs = segments(new URL('./app/', import.meta.url));
    expect(dirs).toContain('sign-in');
    for (const d of dirs) expect(eventsProxyConfig.routes.app.has(d), `src/app/${d} is not in APP_ROUTES`).toBe(true);
  });

  it('keep reserved words out of workspace addresses', () => {
    for (const r of eventsProxyConfig.routes.app) expect(!SLUG_RE.test(r) || RESERVED_SLUGS.has(r), r).toBe(true);
  });
});
