import 'server-only';
import { resolveCoachDevice, touchCoachDevice } from '@rental/db';
import { db } from './db';

/**
 * The coach phone app calls these routes with its device token (Authorization: Bearer …), often
 * from the background with no browser session. Every answer is JSON and never cached.
 */
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function deviceFrom(req: Request) {
  const h = req.headers.get('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(h)?.[1] ?? '';
  const d = token ? await resolveCoachDevice(db, token) : null;
  if (!d) return null;
  const permission = req.headers.get('x-location-permission');
  const appVersion = req.headers.get('x-app-version');
  await touchCoachDevice(db, d.tenantId, d.deviceId, { permission, appVersion });
  return d;
}

export const unauthorized = () => json({ error: 'This phone is not paired. Open the app and sign in again.' }, 401);
