import { z } from 'zod';
import { validLatLng } from '@rental/core';
import { recordClockEvent } from '@rental/db';
import { OrgError } from '@rental/platform';
import { db } from '@/server/db';
import { deviceFrom, json, unauthorized } from '@/server/coach-app';

export const dynamic = 'force-dynamic';

const body = z.object({
  kind: z.enum(['enter', 'exit', 'switch_on', 'switch_off']),
  /** When it happened on the phone (queued events are sent later). */
  at: z.string().datetime({ offset: true }).optional(),
  regionId: z.string().uuid().nullish(),
  fix: z.object({ lat: z.number().finite(), lng: z.number().finite(), accuracy: z.number().finite().min(0).max(100_000).nullish() }).nullish(),
});

/** A clock event is a few hundred bytes. */
const MAX_BODY = 4096;

/** One geofence crossing (or the switch) from the phone app. Always answers with what it did. */
export async function POST(req: Request) {
  const d = await deviceFrom(req);
  if (!d) return unauthorized();
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return json({ error: 'That clock event is too large.' }, 413);
  const text = await req.text().catch(() => '');
  if (text.length > MAX_BODY) return json({ error: 'That clock event is too large.' }, 413);
  let raw: unknown = null;
  try { raw = JSON.parse(text); } catch { raw = null; }
  const p = body.safeParse(raw);
  if (!p.success) return json({ error: 'That clock event did not look right. Update the app.' }, 400);
  const at = p.data.fix ? validLatLng(p.data.fix.lat, p.data.fix.lng) : null;
  const fix = at ? { ...at, accuracyM: p.data.fix?.accuracy == null ? null : Math.round(p.data.fix.accuracy) } : null;
  try {
    const r = await recordClockEvent(db, d.tenantId, { type: 'user', userId: d.userId }, {
      kind: p.data.kind, fix, at: p.data.at ? new Date(p.data.at) : null, source: 'app', deviceId: d.deviceId, regionId: p.data.regionId ?? null,
    });
    return json(r, 200);
  } catch (e) {
    // A refusal the coach should read (409: the phone drops it); anything else is ours (500: the phone retries).
    if (e instanceof OrgError) return json({ ok: false, outcome: 'refused', message: e.message }, 409);
    console.error('coach-app clock failed', e);
    return json({ ok: false, outcome: 'error', message: 'Could not record that just now. The app will try again.' }, 500);
  }
}
