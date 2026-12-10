/**
 * Approvals inbox (plan sections 6, 7 and 11). One inbox for human rule approvals ("under 25 in a
 * luxury car needs manager approval"), publishing settings or rules, and agent actions that need a
 * person. A request carries the exact command to run, a diff, the reason and the evidence. Asking twice
 * for the same subject returns the open request instead of a duplicate.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { withTenant, type AnyDb, type TxOf } from '@rental/platform-db';
type Db = AnyDb;
type Tx = TxOf<AnyDb>;
import { approvals } from '@rental/platform-db/schema';
import { audit, type Actor } from '../../audit/contract';
import { OrgError } from '../../errors/contract';

export type ApprovalKind = 'rule' | 'agent_action' | 'override' | 'setting_publish' | 'rule_publish';
/** Roles that can be required to decide; every product's staff roles include these three. */
export type ApprovalRole = 'owner' | 'admin' | 'manager';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
export type Approval = typeof approvals.$inferSelect;

export type ApprovalRequest = {
  kind: ApprovalKind;
  subject: { type: string; id: string };
  title: string;
  reason: string;
  locationId?: string | null;
  command?: { name: string; payload: unknown } | null;
  diff?: unknown;
  evidence?: { label: string; value?: string; fileId?: string }[];
  /** Who asked: a person, or an agent acting on someone's behalf. */
  requestedBy: { kind: 'user' | 'agent' | 'system'; id: string | null; onBehalfOf?: string | null; name?: string };
  /** The lowest role that may decide; anyone with approvals.decide at or above it. Defaults to manager. */
  requiredRole?: ApprovalRole;
  expiresAt?: Date | null;
};

const ROLE_RANK: Record<string, number> = { owner: 3, admin: 2, manager: 1 };

/** Open (or return the already-open) request, inside the caller's transaction. */
export async function requestApproval(tx: Tx, tenantId: string, actor: Actor, r: ApprovalRequest): Promise<{ approval: Approval; created: boolean }> {
  const [existing] = await tx
    .select()
    .from(approvals)
    .where(and(eq(approvals.kind, r.kind), eq(approvals.subjectType, r.subject.type), eq(approvals.subjectId, r.subject.id), eq(approvals.status, 'pending')))
    .limit(1);
  if (existing) return { approval: existing, created: false };
  const [num] = (await tx.execute<{ number: string }>(sql`select app_next_number('approval', 'APR-', 5) as number`)) as unknown as [{ number: string }];
  const [row] = await tx
    .insert(approvals)
    .values({
      tenantId,
      number: num.number,
      kind: r.kind,
      subjectType: r.subject.type,
      subjectId: r.subject.id,
      locationId: r.locationId ?? null,
      title: r.title.slice(0, 200),
      reason: r.reason.slice(0, 1000),
      command: (r.command ?? null) as never,
      diff: (r.diff ?? null) as never,
      evidence: (r.evidence ?? []) as never,
      requestedBy: r.requestedBy as never,
      requiredRole: r.requiredRole ?? 'manager',
      expiresAt: r.expiresAt ?? null,
    })
    .returning();
  await audit(tx, tenantId, actor, { type: 'approval', id: row!.id }, 'approval.requested', { kind: r.kind, subject: r.subject, title: r.title });
  return { approval: row!, created: true };
}

export function listApprovals(db: Db, tenantId: string, opts: { status?: ApprovalStatus; limit?: number } = {}) {
  return withTenant(db, tenantId, async (tx) => {
    // Expire what has run out first, so the inbox never shows a request that can no longer be acted on.
    await tx.execute(sql`update approvals set status = 'expired' where status = 'pending' and expires_at is not null and expires_at <= now()`);
    const where = opts.status ? eq(approvals.status, opts.status) : undefined;
    return tx.select().from(approvals).where(where).orderBy(desc(approvals.createdAt)).limit(Math.min(opts.limit ?? 100, 500));
  });
}

export function countPendingApprovals(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(approvals).where(and(eq(approvals.status, 'pending'), sql`(expires_at is null or expires_at > now())`));
    return r?.n ?? 0;
  });
}

/**
 * Who decides. `mayDecide` is the app's answer to "may this person decide approval requests?" (its own
 * permission rules); the platform then also requires the request's role or above.
 */
export type Decider = { userId: string; role: string; mayDecide: boolean };

/**
 * Approve or reject. Checks the decider may decide this request (permission and rank), refuses a person
 * approving their own request, and is safe against double clicks (only a pending row can change).
 * Returns the decided row; on approval the caller runs `command` through the normal command path.
 */
export function decideApproval(db: Db, tenantId: string, decider: Decider, id: string, decision: 'approved' | 'rejected', note?: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.select().from(approvals).where(eq(approvals.id, id)).for('update').limit(1);
    if (!row) throw new OrgError('Request not found.', 'not_found');
    if (row.status !== 'pending') throw new OrgError(`This request is already ${row.status}.`, 'conflict');
    if (row.expiresAt && row.expiresAt <= new Date()) {
      await tx.update(approvals).set({ status: 'expired' }).where(eq(approvals.id, id));
      throw new OrgError('This request has expired.', 'conflict');
    }
    if (!decider.mayDecide) throw new OrgError('You cannot decide approval requests.', 'forbidden');
    const required = row.requiredRole ?? 'manager';
    const need = ROLE_RANK[required] ?? 1;
    if ((ROLE_RANK[decider.role] ?? 0) < need) throw new OrgError(`This request needs ${/^[aeiou]/.test(required) ? 'an' : 'a'} ${required} or above.`, 'forbidden');
    const by = row.requestedBy as { kind: string; id: string | null };
    if (by.kind === 'user' && by.id === decider.userId) throw new OrgError('You cannot approve your own request.', 'forbidden');
    if (decision === 'rejected' && !note?.trim()) throw new OrgError('Say why the request is rejected.', 'invalid');
    const [done] = await tx
      .update(approvals)
      .set({ status: decision, decidedByUserId: decider.userId, decidedAt: new Date(), decisionNote: note?.trim().slice(0, 1000) || null })
      .where(and(eq(approvals.id, id), eq(approvals.status, 'pending')))
      .returning();
    await audit(tx, tenantId, { type: 'user', userId: decider.userId }, { type: 'approval', id }, `approval.${decision}`, { note: note ?? null, title: row.title });
    return done!;
  });
}

/** The requester withdraws a pending request. */
export function cancelApproval(db: Db, tenantId: string, actor: Actor, id: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [done] = await tx.update(approvals).set({ status: 'cancelled' }).where(and(eq(approvals.id, id), eq(approvals.status, 'pending'))).returning();
    if (!done) throw new OrgError('Only a pending request can be withdrawn.', 'conflict');
    await audit(tx, tenantId, actor, { type: 'approval', id }, 'approval.cancelled');
    return done;
  });
}
