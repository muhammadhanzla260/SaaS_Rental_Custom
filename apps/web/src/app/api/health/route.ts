import { databaseHealth } from '@rental/db';
import { db } from '@/server/db';

export const dynamic = 'force-dynamic';

/** Uptime check: 200 when the app can reach its database, 503 otherwise. Rate-limited by proxy.ts. */
export async function GET() {
  const database = await databaseHealth(db);
  const body = { ok: database.ok, database: { ok: database.ok, latencyMs: database.latencyMs }, region: process.env.VERCEL_REGION ?? 'local', at: new Date().toISOString() };
  return Response.json(body, { status: database.ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
