import 'server-only';
import { createDb } from '@rental/db';

/**
 * Live updates (finding W10). One LISTEN connection per server process receives every outbox
 * notification (workspace id + event name) and hands it to the open streams of that workspace.
 * Production replaces the database channel with Redis pub/sub per regional cell; the shape stays.
 */
export type LiveEvent = { name: string; kind: string };
type Listener = (e: LiveEvent) => void;

const g = globalThis as unknown as { rhLive?: { byTenant: Map<string, Set<Listener>>; started: Promise<void> | null } };
const state = (g.rhLive ??= { byTenant: new Map(), started: null });

function start(): Promise<void> {
  if (state.started) return state.started;
  const { client } = createDb(process.env.DATABASE_URL ?? '', { max: 1 });
  state.started = client
    .listen('rh_live', (payload) => {
      try {
        const m = JSON.parse(payload) as { t: string; n: string; k: string };
        const set = state.byTenant.get(m.t);
        if (set) for (const fn of set) fn({ name: m.n, kind: m.k });
      } catch {
        // malformed notification: ignore
      }
    })
    .then(() => undefined)
    .catch((e: unknown) => {
      state.started = null; // retry on the next subscriber
      throw e;
    });
  return state.started;
}

/** Subscribe to one workspace's events. Returns the unsubscribe function. */
export async function subscribeLive(tenantId: string, fn: Listener): Promise<() => void> {
  await start();
  let set = state.byTenant.get(tenantId);
  if (!set) state.byTenant.set(tenantId, (set = new Set<Listener>()));
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (!set!.size) state.byTenant.delete(tenantId);
  };
}
