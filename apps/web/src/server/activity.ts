import 'server-only';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after } from 'next/server';
import { logActivity, type ActivityInput } from '@rental/db';
import { db } from './db';

/**
 * Platform activity log, server side. Writes never block or break a request: they go out after the
 * response (next/server `after`) when a request is in flight, otherwise fire and forget.
 */

export function sessionKeyOf(token: string | null | undefined): string | null {
  return token ? createHash('sha256').update(token).digest('hex').slice(0, 16) : null;
}

/** Query values that may carry secrets or personal data are blanked; keys stay (they say what was open). */
const SECRET_KEYS = /token|code|key|secret|password|email|phone|otp|sig|auth/i;
export function cleanPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, 'http://x');
    const params = [...u.searchParams.entries()].map(([k, v]) => `${k}=${SECRET_KEYS.test(k) ? '…' : v.slice(0, 60)}`);
    // Customer links (/q/<token>) carry the token in the path itself.
    const path = u.pathname.replace(/^\/q\/[^/]+/, '/q/…').replace(/\/(reset-password|invite)\/[^/]+/, '/$1/…');
    return params.length ? `${path}?${params.join('&')}` : path;
  } catch {
    return null;
  }
}

/** "saveProductAction" -> "Save product". */
export function humanizeAction(name: string): string {
  const base = name.replace(/Action$/, '');
  const words = base.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Server action id -> exported function name, from the build's server-reference manifest (Next keeps it
 * next to the server bundle at runtime). Read once; unknown ids fall back to the id itself.
 */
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
