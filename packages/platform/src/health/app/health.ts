import { sql } from 'drizzle-orm';
import type { AnyDb as Db } from '@rental/platform-db';

/** Liveness of the database for uptime checks: one trivial query and its latency. No tenant data. */
export async function databaseHealth(db: Db): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = performance.now();
  try {
    await db.execute(sql`select 1`);
    return { ok: true, latencyMs: Math.round(performance.now() - started) };
  } catch (e) {
    return { ok: false, latencyMs: Math.round(performance.now() - started), error: (e as Error).message.slice(0, 200) };
  }
}
