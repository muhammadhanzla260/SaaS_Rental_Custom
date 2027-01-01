import { sql } from 'drizzle-orm';
import type { AnyDb as Db } from '@rental/platform-db';
import { log } from '../../errors/contract';

/**
 * Platform activity log (activity_events, platform baseline): what every person in every workspace did, saw and ran into.
 * Each app writes batches through app_log_activity (fire and forget: logging never breaks a request);
 * only the platform owner reads, through app_platform_activity*, which also fold in audit_log (data
 * changes) and messages (email/SMS delivery) so the console shows one timeline.
 */

export type ActivityKind = 'page' | 'click' | 'action' | 'auth' | 'error' | 'client_error' | 'ui' | 'system';
export type ActivityOutcome = 'ok' | 'fail' | 'error' | 'info';

export type ActivityInput = {
  at?: Date | string;
  tenantId?: string | null;
  userId?: string | null;
  sessionKey?: string | null;
  kind: ActivityKind;
  name: string;
  outcome?: ActivityOutcome;
  message?: string | null;
  path?: string | null;
  durationMs?: number | null;
  requestId?: string | null;
  reference?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  meta?: Record<string, unknown> | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A real IPv4 or IPv6 address, or nothing (the column is inet; anything else would fail the batch).
const IP = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]+(%\w+)?)$/i;

function row(e: ActivityInput) {
  const at = e.at ? new Date(e.at) : new Date();
  return {
    at: Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString(),
    tenant_id: e.tenantId && UUID.test(e.tenantId) ? e.tenantId : null,
    user_id: e.userId ?? null,
    session_key: e.sessionKey ?? null,
    kind: e.kind,
    name: e.name,
    outcome: e.outcome ?? 'info',
    message: e.message ?? null,
    path: e.path ?? null,
    duration_ms: typeof e.durationMs === 'number' && Number.isFinite(e.durationMs) ? Math.round(e.durationMs) : null,
    request_id: e.requestId ?? null,
    reference: e.reference ?? null,
    ip: e.ip && IP.test(e.ip) ? e.ip : null,
    user_agent: e.userAgent ?? null,
    meta: e.meta ?? null,
  };
}

/** Write a batch. Never throws: a logging failure is reported to the server log and dropped. */
export async function logActivity(db: Db, events: ActivityInput[]): Promise<number> {
  if (!events.length) return 0;
  try {
    const rows = events.slice(0, 100).map(row);
    const [r] = await db.execute<{ n: number }>(sql`select app_log_activity(${JSON.stringify(rows)}::jsonb) as n`);
    return Number(r?.n ?? 0);
  } catch (e) {
    log('warn', 'activity log write failed', { service: 'activity', error: e instanceof Error ? e.message : String(e) });
    return 0;
  }
}

export type ActivityRow = {
  id: string; at: Date; source: 'activity' | 'audit' | 'messages'; kind: ActivityKind | 'change' | 'message'; name: string; outcome: ActivityOutcome;
  message: string | null; path: string | null; durationMs: number | null; userId: string | null; userName: string | null; userEmail: string | null;
  requestId: string | null; reference: string | null; ip: string | null; userAgent: string | null; meta: Record<string, unknown> | null;
};

export type ActivityFilter = {
  tenantId: string; userId?: string | null; kinds?: string[] | null; issuesOnly?: boolean; since?: Date | null; before?: Date | null; q?: string | null; limit?: number;
};

/** One workspace's timeline (console). */
export async function listPlatformActivity(db: Db, adminId: string, f: ActivityFilter): Promise<ActivityRow[]> {
  const kinds = f.kinds?.length ? `{${f.kinds.map((k) => k.replace(/[^a-z_]/g, '')).join(',')}}` : null;
  const rows = await db.execute<{
    id: string; at: string; source: ActivityRow['source']; kind: ActivityRow['kind']; name: string; outcome: ActivityOutcome; message: string | null; path: string | null;
    duration_ms: number | null; user_id: string | null; user_name: string | null; user_email: string | null; request_id: string | null; reference: string | null;
    ip: string | null; user_agent: string | null; meta: Record<string, unknown> | null;
  }>(sql`select * from app_platform_activity(${adminId}, ${f.tenantId}::uuid, ${f.userId ?? null}, ${kinds}::text[], ${f.issuesOnly ?? false},
    ${f.since?.toISOString() ?? null}::timestamptz, ${f.before?.toISOString() ?? null}::timestamptz, ${f.q ?? null}, ${f.limit ?? 200}::int)`);
  return [...rows].map((r) => ({
    id: r.id, at: new Date(r.at), source: r.source, kind: r.kind, name: r.name, outcome: r.outcome, message: r.message, path: r.path, durationMs: r.duration_ms,
    userId: r.user_id, userName: r.user_name, userEmail: r.user_email, requestId: r.request_id, reference: r.reference, ip: r.ip, userAgent: r.user_agent, meta: r.meta,
  }));
}

export type ActivityPerson = {
  userId: string; name: string | null; email: string | null; role: string | null; member: boolean; lastSeen: Date | null;
  events: number; pages: number; actionsOk: number; actionsFailed: number; errors: number; sessions: number;
};

/** People in a workspace with their activity in the window (members with none are listed too). */
export async function platformActivityPeople(db: Db, adminId: string, tenantId: string, since: Date): Promise<ActivityPerson[]> {
  const rows = await db.execute<{
    user_id: string; name: string | null; email: string | null; role: string | null; member: boolean; last_seen: string | null; events: string; pages: string;
    actions_ok: string; actions_failed: string; errors: string; sessions: string;
  }>(sql`select * from app_platform_activity_people(${adminId}, ${tenantId}::uuid, ${since.toISOString()}::timestamptz)`);
  return [...rows].map((r) => ({
    userId: r.user_id, name: r.name, email: r.email, role: r.role, member: r.member, lastSeen: r.last_seen ? new Date(r.last_seen) : null,
    events: Number(r.events), pages: Number(r.pages), actionsOk: Number(r.actions_ok), actionsFailed: Number(r.actions_failed), errors: Number(r.errors), sessions: Number(r.sessions),
  }));
}

export type ActivityIssue = {
  kind: string; name: string; message: string; outcome: ActivityOutcome; hits: number; people: number; firstAt: Date; lastAt: Date; lastReference: string | null;
};

/** Problems in a workspace, grouped (same failure many times = one line with a count). */
export async function platformActivityIssues(db: Db, adminId: string, tenantId: string, since: Date, userId?: string | null): Promise<ActivityIssue[]> {
  const rows = await db.execute<{
    kind: string; name: string; message: string; outcome: ActivityOutcome; hits: string; people: string; first_at: string; last_at: string; last_reference: string | null;
  }>(sql`select * from app_platform_activity_issues(${adminId}, ${tenantId}::uuid, ${since.toISOString()}::timestamptz, ${userId ?? null})`);
  return [...rows].map((r) => ({
    kind: r.kind, name: r.name, message: r.message, outcome: r.outcome, hits: Number(r.hits), people: Number(r.people),
    firstAt: new Date(r.first_at), lastAt: new Date(r.last_at), lastReference: r.last_reference,
  }));
}

export type ActivityOrgStats = { tenantId: string; events: number; issues: number; errors: number; people: number; lastAt: Date | null };

/** Activity per workspace in the window (console organization picker). */
export async function platformActivityOrgs(db: Db, adminId: string, since: Date): Promise<ActivityOrgStats[]> {
  const rows = await db.execute<{ tenant_id: string; events: string; issues: string; errors: string; people: string; last_at: string | null }>(
    sql`select * from app_platform_activity_orgs(${adminId}, ${since.toISOString()}::timestamptz)`,
  );
  return [...rows].map((r) => ({
    tenantId: r.tenant_id, events: Number(r.events), issues: Number(r.issues), errors: Number(r.errors), people: Number(r.people), lastAt: r.last_at ? new Date(r.last_at) : null,
  }));
}

/** A workspace as the platform console lists it (every product database has the same tenants table). */
export type ConsoleOrg = {
  id: string; slug: string; name: string; status: 'trial' | 'active' | 'past_due' | 'suspended' | 'closed'; plan: string;
  createdAt: Date; onboardedAt: Date | null; brandColor: string; logoFileId: string | null; timezone: string; country: string;
  closedAt: Date | null; ownerName: string | null; ownerEmail: string | null; ownerPending: boolean; users: number;
};

/** Every workspace in this database, newest first (console). The SQL function checks the admin again. */
export async function listConsoleOrgs(db: Db, adminId: string): Promise<ConsoleOrg[]> {
  const rows = await db.execute<{
    id: string; slug: string; name: string; status: ConsoleOrg['status']; plan: string; created_at: string; onboarded_at: string | null;
    brand_color: string; logo_file_id: string | null; timezone: string; country: string; closed_at: string | null;
    owner_name: string | null; owner_email: string | null; owner_pending: boolean; users: number;
  }>(sql`select * from app_platform_orgs(${adminId})`);
  return [...rows].map((r) => ({
    id: r.id, slug: r.slug, name: r.name, status: r.status, plan: r.plan, createdAt: new Date(r.created_at),
    onboardedAt: r.onboarded_at ? new Date(r.onboarded_at) : null, brandColor: r.brand_color, logoFileId: r.logo_file_id,
    timezone: r.timezone, country: r.country, closedAt: r.closed_at ? new Date(r.closed_at) : null,
    ownerName: r.owner_name, ownerEmail: r.owner_email, ownerPending: r.owner_pending, users: r.users,
  }));
}

export type ConsoleAuditRow = {
  id: string; at: Date; tenantId: string; tenantName: string | null; tenantSlug: string | null; actorType: string;
  actorName: string | null; actorEmail: string | null; entityType: string; action: string; changes: unknown; ip: string | null;
};

/** Audit log across every workspace in this database (console). */
export async function listConsoleAudit(db: Db, adminId: string, opts: { limit?: number; tenantId?: string | null; platformOnly?: boolean } = {}): Promise<ConsoleAuditRow[]> {
  const rows = await db.execute<{
    id: string; at: string; tenant_id: string; tenant_name: string | null; tenant_slug: string | null; actor_type: string; actor_name: string | null;
    actor_email: string | null; entity_type: string; action: string; changes: unknown; ip: string | null;
  }>(sql`select * from app_platform_audit(${adminId}, ${opts.limit ?? 200}::int, ${opts.tenantId ?? null}::uuid, ${opts.platformOnly ?? false})`);
  return [...rows].map((r) => ({
    id: r.id, at: new Date(r.at), tenantId: r.tenant_id, tenantName: r.tenant_name, tenantSlug: r.tenant_slug, actorType: r.actor_type,
    actorName: r.actor_name, actorEmail: r.actor_email, entityType: r.entity_type, action: r.action, changes: r.changes, ip: r.ip,
  }));
}
