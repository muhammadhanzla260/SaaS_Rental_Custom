import 'server-only';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after } from 'next/server';
import { activeImpersonation, cleanActivityPath, logActivity, resolveTenantMembership, type ActivityInput } from '@rental/platform';
import { portalFor } from '@rental/property/server';
import { APP_ROUTE_SEGMENTS } from '../routes';
import { db } from './db';

/**
 * Platform activity log for the property app, server side (the same log and screens as the events
 * console, in the property database). Writes never block or break a request: they go out after the
 * response (next/server `after`) when a request is in flight, otherwise fire and forget.
 */

export function sessionKeyOf(token: string | null | undefined): string | null {
  return token ? createHash('sha256').update(token).digest('hex').slice(0, 16) : null;
}

/** Emailed links carry a secret token in the path: the segment after each of these is blanked in the log (QA QM-PC-01). */
export const TOKEN_ROUTES = ['/sign', '/sign/p', '/owner-invite', '/tenant-invite', '/proposal', '/pay', '/job', '/apply/status', '/reset-password', '/invite'] as const;
export const cleanPath = (raw: string | null | undefined) => cleanActivityPath(raw, TOKEN_ROUTES);

/** The workspace in an address (/<slug>/...), or null for the app's own pages and portals. */
export function slugOfPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const first = new URL(raw, 'http://x').pathname.split('/').filter(Boolean)[0];
    return first && !APP_ROUTE_SEGMENTS.has(first) && /^[a-z0-9-]{3,40}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

/** /owner/<slug>/... and /tenant/<slug>/...: the owner and tenant portals of a workspace. */
export function portalOfPath(raw: string | null | undefined): { kind: 'owner' | 'tenant'; slug: string } | null {
  if (!raw) return null;
  try {
    const [kind, slug] = new URL(raw, 'http://x').pathname.split('/').filter(Boolean);
    return (kind === 'owner' || kind === 'tenant') && slug && /^[a-z0-9-]{3,40}$/.test(slug) ? { kind, slug } : null;
  } catch {
    return null;
  }
}

/**
 * Which workspace's log an event from this address belongs to, checked for this person: a workspace they are
 * a member of (or support), or the owner/tenant portal of a workspace where they are that owner or tenant.
 * Anything else gets no workspace. Never throws.
 */
export async function workspaceOf(path: string | null | undefined, userId: string, sessionToken?: string | null): Promise<{ tenantId: string | null; meta: Record<string, unknown> }> {
  try {
    const portal = portalOfPath(path);
    if (portal) {
      const me = await portalFor(db, userId, portal.slug, portal.kind);
      return { tenantId: me?.tenant_id ?? null, meta: me ? { portal: portal.kind } : {} };
    }
    const slug = slugOfPath(path);
    if (!slug) return { tenantId: null, meta: {} };
    const resolved = await resolveTenantMembership(db, slug, userId);
    if (!resolved) return { tenantId: null, meta: {} };
    if (resolved.membership) return { tenantId: resolved.tenant.id, meta: {} };
    const support = sessionToken ? await activeImpersonation(db, userId, sessionToken, resolved.tenant.id) : null;
    return support ? { tenantId: resolved.tenant.id, meta: { support: true } } : { tenantId: null, meta: {} };
  } catch {
    return { tenantId: null, meta: {} };
  }
}

/** "sendPacketAction" -> "Send packet". */
export function humanizeAction(name: string): string {
  const base = name.replace(/Action$/, '');
  const words = base.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Server action id -> exported function name, from the build's server-reference manifest. Read once. */
let manifest: Map<string, { name: string; file: string }> | null = null;
function loadManifest() {
  if (manifest) return manifest;
  manifest = new Map();
  try {
    const file = join(/* turbopackIgnore: true */ process.cwd(), '.next', 'server', 'server-reference-manifest.json');
    const json = JSON.parse(readFileSync(file, 'utf8')) as { node?: Record<string, { exportedName?: string; filename?: string }> };
    for (const [id, v] of Object.entries(json.node ?? {})) {
      if (v.exportedName) manifest.set(id, { name: v.exportedName, file: (v.filename ?? '').split('/').pop()?.replace(/\.tsx?$/, '') ?? '' });
    }
  } catch {
    // Development or an unusual host layout: names fall back to the action id.
  }
  return manifest;
}

export function actionNameFor(actionId: string | null | undefined): { name: string; fn: string | null; area: string | null } {
  if (!actionId) return { name: 'Server action', fn: null, area: null };
  const hit = loadManifest().get(actionId);
  if (!hit) return { name: `Server action ${actionId.slice(0, 8)}`, fn: null, area: null };
  return { name: humanizeAction(hit.name), fn: hit.name, area: hit.file || null };
}

/** Queue events for the activity log without delaying the response. */
export function track(events: ActivityInput | ActivityInput[]) {
  const list = Array.isArray(events) ? events : [events];
  if (!list.length) return;
  const write = () => logActivity(db, list).then(() => undefined);
  try {
    after(write);
  } catch {
    // Outside a request (instrumentation, scripts): write straight away.
    void write();
  }
}
