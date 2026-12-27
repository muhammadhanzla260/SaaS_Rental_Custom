import 'server-only';
import { cookies } from 'next/headers';
import { coachCandidates } from '@rental/db';
import { db } from './db';

/**
 * A platform admin's support session can open the coach portal as one coach (to see exactly what they see and
 * help with a stuck checklist). The choice lives in this cookie as "<support session id>.<user id>": it only
 * counts for the same open support session, and only for a coach or crew member of that workspace.
 */
export const SUPPORT_COACH_COOKIE = 'rh-support-coach';

export type SupportCoach = { id: string; name: string; email: string; image: string | null; role: 'coach' | 'crew'; vehicle: string | null };

/** Coaches and crew a support session can open the portal as. */
export async function supportCoachChoices(tenantId: string): Promise<SupportCoach[]> {
  const rows = await coachCandidates(db, tenantId);
  return rows.map((r) => ({ id: r.userId, name: r.name, email: r.email, image: r.image ?? null, role: r.role as 'coach' | 'crew', vehicle: r.vehicle ?? null }));
}

/** The coach this support session is working as in the portal, or null. */
export async function supportCoachOf(tenantId: string, impersonationId: string): Promise<SupportCoach | null> {
  const raw = (await cookies()).get(SUPPORT_COACH_COOKIE)?.value;
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot < 1 || raw.slice(0, dot) !== impersonationId) return null;
  const userId = raw.slice(dot + 1);
  return (await supportCoachChoices(tenantId)).find((c) => c.id === userId) ?? null;
}
