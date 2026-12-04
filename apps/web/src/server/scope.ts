import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { cache } from 'react';
import { setLocationScope } from '@rental/db';

/**
 * Which locations the signed-in member may see, for this request only (QA B-14). getTenantContext
 * fills it in; withTenant passes it to the database, where row-level security does the limiting.
 * Server actions get their own holder from run(); pages share one per request through React cache.
 *
 * The holder also remembers who is acting in which workspace (set by getTenantContext after the
 * membership check), so run() can write the action to the platform activity log afterwards.
 */
export type RequestWho = { tenantId: string; userId: string; sessionKey: string; support: boolean };
export type Holder = { locationIds: string[] | null; who?: RequestWho };
const actionScope = new AsyncLocalStorage<Holder>();
const pageScope = cache((): Holder => ({ locationIds: null }));

const holder = (): Holder => actionScope.getStore() ?? pageScope();

export function setRequestLocations(ids: string[] | null) {
  holder().locationIds = ids;
}

export function setRequestWho(who: RequestWho) {
  try {
    holder().who = who;
  } catch {
    // Outside a request (tests, scripts): nothing to remember.
  }
}

/** Runs a server action in its own holder; pass one in to read it afterwards (run() does, for the activity log). */
export function inActionScope<T>(fn: () => Promise<T>, h: Holder = { locationIds: null }) {
  return actionScope.run(h, fn);
}

setLocationScope(() => {
  try {
    return holder().locationIds;
  } catch {
    return null;
  }
});
