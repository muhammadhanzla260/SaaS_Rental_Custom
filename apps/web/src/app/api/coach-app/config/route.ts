import { coachAppConfig } from '@rental/db';
import { db } from '@/server/db';
import { deviceFrom, json, unauthorized } from '@/server/coach-app';

export const dynamic = 'force-dynamic';

/** The warehouse zones to watch and whether the coach is on the clock (the app refreshes this when it opens and after each event). */
export async function GET(req: Request) {
  const d = await deviceFrom(req);
  if (!d) return unauthorized();
  return json(await coachAppConfig(db, d.tenantId, d.userId));
}
