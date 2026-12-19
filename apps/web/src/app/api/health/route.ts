import { databaseHealth } from '@rental/platform';
import { db } from '@/server/db';

export const dynamic = 'force-dynamic';

/** Uptime check: 200 when the app can reach its database, 503 otherwise. Rate-limited by proxy.ts. */
export async function GET(request: Request) {
  const database = await databaseHealth(db);
  // Timings help an attacker see when a flood is working: shown only to the monitor that knows HEALTH_TOKEN (QA info note).
  const token = process.env.HEALTH_TOKEN;
  const detailed = !!token && request.headers.get('x-health-token') === token;
  const body = detailed
    ? { ok: database.ok, database: { ok: database.ok, latencyMs: database.latencyMs }, region: process.env.VERCEL_REGION ?? 'local', at: new Date().toISOString() }
    : { ok: database.ok };
  return Response.json(body, { status: database.ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
