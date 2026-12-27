import type { AnyDb, TxOf } from '@rental/platform-db';
type Tx = TxOf<AnyDb>;
import { auditLog } from '@rental/platform-db/schema';

export type Actor = {
  type: 'user' | 'system' | 'customer' | 'api' | 'ai' | 'platform';
  userId?: string | null;
  ip?: string | null;
  /**
   * A platform admin's support session working in the coach portal for one coach: userId stays the admin
   * (who really did it), asUserId is the coach whose portal it was. Coach services act for asUserId.
   */
  asUserId?: string | null;
};

/** The person a coach-portal step is for: the coach a support session is helping, else the actor. */
export function portalUserId(actor: Actor): string {
  const id = actor.asUserId ?? actor.userId;
  if (!id) throw new Error('A coach-portal step needs a person.');
  return id;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Shallow before/after diff, so the log stores only what changed. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes[key] = { from: before[key], to: after[key] };
  }
  return changes;
}

export async function audit(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  entity: { type: string; id: string },
  action: string,
  changes?: unknown,
) {
  await tx.insert(auditLog).values({
    tenantId,
    actorType: actor.type,
    actorUserId: actor.userId ?? null,
    entityType: entity.type,
    entityId: entity.id,
    action,
    // Support working in a coach's portal: the row names the admin, and the coach it was done for.
    changes: (actor.asUserId
      ? { ...(isPlainObject(changes) ? changes : changes == null ? {} : { value: changes }), onBehalfOfUserId: actor.asUserId }
      : (changes ?? null)) as never,
    ip: actor.ip ?? null,
  });
}
