/**
 * The compliance review calendar (M&G plan page 10). Weekly, monthly and quarterly reviews appear by
 * themselves; a review before marketing appears when a listing is published and one before move-in when
 * an application becomes a lease; license, insurance and complaint items are added by hand. One person
 * prepares a review (ticks the checklist, notes findings and corrective actions) and the broker approves
 * it. An approved review is a fixed record; only the date the correction was finished can be added.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { run, today } from './run';

export const REVIEW_KINDS = ['before_marketing', 'before_move_in', 'weekly', 'monthly', 'quarterly', 'renewal', 'complaint', 'other'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];
export const REVIEW_KIND_LABELS: Record<ReviewKind, string> = {
  before_marketing: 'Before marketing', before_move_in: 'Before move-in', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly',
  renewal: 'License and insurance renewal', complaint: 'Complaint or regulator request', other: 'Other',
};

/** What the broker checks, from the plan's review calendar. */
export const REVIEW_CHECKLISTS: Record<ReviewKind, string[]> = {
  before_marketing: ['Owner authority and signed management agreement', 'Listing terms match what the owner approved', 'Advertising names the brokerage correctly', 'Disclosures ready (flood, owner/manager, lead for pre-1978)', 'Written selection criteria published', 'Access controls and any unescorted-access program approved'],
  before_move_in: ['Screening decision documented', 'Required notices sent and any accommodation handled', 'Lease and disclosures signed', 'Move-in money cleared', 'Keys, codes and condition form handed over'],
  weekly: ['New deposits made within two working days', 'Past-due balances reviewed', 'Consumer complaints reviewed', 'Urgent repair deadlines on track', 'Accommodation requests answered', 'Upcoming notice dates assigned', 'Each exception has a due date'],
  monthly: ['Trust reconciliation approved', 'Owner statements issued and proofed', 'Spot-check one advertisement', 'Spot-check one completed transaction', 'Spot-check one closed repair or deposit file', 'Earlier exceptions followed through'],
  quarterly: ['Website and office notices current (Consumer Protection Notice, IABS)', 'Advertising reviewed', 'Staff permissions reviewed', 'Trust account access roster reviewed', 'Vendor insurance and coverage active', 'Rule and form changes applied'],
  renewal: ['Broker and entity license renewal', 'Continuing education and Broker Responsibility course', 'Insurance (E&O, general liability)', 'Sponsorship, assumed-name or designated-broker changes filed'],
  complaint: ['Receipt date, source and response deadline recorded', 'Messages and original documents preserved', 'Broker reviewed the facts', 'Counsel or insurer involved where needed', 'Response and corrective action sent'],
  other: [],
};

export type ChecklistItem = { text: string; done: boolean };
export type ReviewRow = {
  id: string; kind: ReviewKind; title: string; period: string | null; subjectType: string | null; subjectId: string | null; dueOn: string; checklist: ChecklistItem[];
  status: 'open' | 'prepared' | 'approved'; preparer: string | null; preparerName: string | null; preparedAt: string | null; findings: string | null;
  correctiveAction: string | null; correctiveDueOn: string | null; correctedOn: string | null; approvedBy: string | null; approverName: string | null; approvedAt: string | null; overdue: boolean;
};

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};
const checklistOf = (kind: ReviewKind) => JSON.stringify(REVIEW_CHECKLISTS[kind].map((text) => ({ text, done: false })));

// --- periods ---------------------------------------------------------------------------------------

const at = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (s: string, days: number) => { const d = at(s); d.setUTCDate(d.getUTCDate() + days); return iso(d); };

/** The ISO week (Monday start) a date falls in, with its Sunday. */
export function isoWeek(date: string): { key: string; ends: string } {
  const d = at(date);
  const dow = (d.getUTCDay() + 6) % 7; // Monday 0
  const thursday = plus(date, 3 - dow);
  const year = Number(thursday.slice(0, 4));
  // Week 1 is the week with 4 January in it.
  const jan4 = `${year}-01-04`;
  const firstThursday = plus(jan4, 3 - ((at(jan4).getUTCDay() + 6) % 7));
  const week = 1 + Math.round((at(thursday).getTime() - at(firstThursday).getTime()) / (7 * 86_400_000));
  return { key: `${year}-W${String(week).padStart(2, '0')}`, ends: plus(date, 6 - dow) };
}

export function periodsFor(date: string) {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const monthEnd = iso(new Date(Date.UTC(y, m, 0)));
  const q = Math.ceil(m / 3);
  const quarterEnd = iso(new Date(Date.UTC(y, q * 3, 0)));
  return [
    { kind: 'weekly' as const, ...isoWeek(date), label: 'Weekly review' },
    { kind: 'monthly' as const, key: date.slice(0, 7), ends: monthEnd, label: 'Monthly review' },
    { kind: 'quarterly' as const, key: `${y}-Q${q}`, ends: quarterEnd, label: 'Quarterly review' },
  ];
}

/** Make sure this week's, month's and quarter's reviews exist. Safe to call often. */
export async function ensureRecurringReviewsTx(tx: Tx, tenantId: string) {
  const t = await today(tx);
  const lag = await settingTx(tx, P.complianceDueDays);
  for (const p of periodsFor(t)) {
    await tx.execute(sql`insert into property.compliance_reviews (tenant_id, kind, title, period, due_on, checklist, created_by)
      values (${tenantId}, ${p.kind}, ${`${p.label} ${p.key}`}, ${p.key}, ${plus(p.ends, lag)}::date, ${checklistOf(p.kind)}::jsonb, 'system')
      on conflict (tenant_id, kind, period) where period is not null do nothing`);
  }
}

/** A review tied to an event (a listing going to market, a lease about to start). Made once per subject. */
export async function eventReviewTx(tx: Tx, tenantId: string, by: string, r: { kind: 'before_marketing' | 'before_move_in'; subjectType: 'listing' | 'lease'; subjectId: string; title: string; dueOn?: string }) {
  await tx.execute(sql`insert into property.compliance_reviews (tenant_id, kind, title, subject_type, subject_id, due_on, checklist, created_by)
    values (${tenantId}, ${r.kind}, ${r.title.slice(0, 200)}, ${r.subjectType}, ${r.subjectId}, coalesce(${r.dueOn ?? null}::date, current_date), ${checklistOf(r.kind)}::jsonb, ${by})
    on conflict (tenant_id, kind, subject_id) where subject_id is not null do nothing`);
}

// --- reading ---------------------------------------------------------------------------------------

export function listComplianceReviews(db: Db, tenantId: string, opts: { include?: 'open' | 'all' } = {}) {
  return run(db, tenantId, async (tx) => {
    await ensureRecurringReviewsTx(tx, tenantId);
    const list = await rows<ReviewRow>(tx, sql`
      select r.id, r.kind, r.title, r.period, r.subject_type as "subjectType", r.subject_id as "subjectId", r.due_on::text as "dueOn", r.checklist, r.status,
        r.preparer, pu.name as "preparerName", to_char(r.prepared_at, 'YYYY-MM-DD') as "preparedAt", r.findings, r.corrective_action as "correctiveAction",
        r.corrective_due_on::text as "correctiveDueOn", r.corrected_on::text as "correctedOn", r.approved_by as "approvedBy", au.name as "approverName",
        to_char(r.approved_at, 'YYYY-MM-DD') as "approvedAt", (r.status <> 'approved' and r.due_on < current_date) as overdue
      from property.compliance_reviews r left join public.users pu on pu.id = r.preparer left join public.users au on au.id = r.approved_by
      where ${opts.include === 'all'} or r.status <> 'approved' or r.approved_at > now() - interval '45 days'
        or (r.corrective_action is not null and r.corrected_on is null)
      order by (r.status = 'approved'), r.due_on, r.created_at limit 300`);
    // Live numbers the weekly review looks at.
    const [live] = await rows<{ pastDue: number; emergencies: number; noticeDates: number; complaints: number }>(tx, sql`select
      (select count(distinct c.lease_id) from property.charges c join property.leases l on l.id = c.lease_id and l.tenant_id = c.tenant_id and l.status = 'active'
        where c.due_on < current_date and c.amount_minor > coalesce((select sum(x.amount_minor) from property.allocations x where x.charge_id = c.id and x.reversed_at is null), 0))::int as "pastDue",
      (select count(*) from property.work_orders where priority in ('emergency','high') and status not in ('completed','cancelled'))::int as emergencies,
      (select count(*) from property.leases where status = 'active' and term_ends_on between current_date and current_date + 90)::int as "noticeDates",
      (select count(*) from property.compliance_reviews where kind = 'complaint' and status <> 'approved')::int as complaints`);
    return { reviews: list, live: live!, secondPerson: await settingTx(tx, P.complianceSecondPerson) };
  });
}

// --- changing --------------------------------------------------------------------------------------

const addSchema = z.object({
  kind: z.enum(['renewal', 'complaint', 'other']),
  title: z.string().trim().min(3, 'Give the review a title.').max(200),
  dueOn: z.iso.date('Enter the due date.'),
  notes: z.string().trim().max(4000).optional(),
});

/** A one-off item: a license or insurance renewal, a complaint or regulator request, anything else. */
export function addComplianceReview(db: Db, tenantId: string, actor: Actor, input: z.input<typeof addSchema>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const a = addSchema.parse(input);
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.compliance_reviews (tenant_id, kind, title, due_on, checklist, findings, created_by)
      values (${tenantId}, ${a.kind}, ${a.title}, ${a.dueOn}::date, ${checklistOf(a.kind)}::jsonb, ${a.notes || null}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'compliance_review', id: r!.id }, 'compliance.added', { kind: a.kind, title: a.title });
    return r!.id;
  });
}

const prepareSchema = z.object({
  done: z.array(z.number().int().min(0).max(50)),
  findings: z.string().trim().max(4000).optional(),
  correctiveAction: z.string().trim().max(4000).optional(),
  correctiveDueOn: z.iso.date().optional(),
});

/** The preparer ticks what was checked and writes down what was found. Can be redone until approved. */
export function prepareComplianceReview(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof prepareSchema>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const p = prepareSchema.parse(input);
    const [r] = await rows<{ status: string; checklist: ChecklistItem[] }>(tx, sql`select status, checklist from property.compliance_reviews where id = ${z.uuid().parse(id)} for update`);
    if (!r) throw new OrgError('Review not found.', 'not_found');
    if (r.status === 'approved') throw new OrgError('This review is already approved.', 'conflict');
    const checklist = r.checklist.map((c, i) => ({ text: c.text, done: p.done.includes(i) }));
    const missing = checklist.filter((c) => !c.done).length;
    if (missing && !p.findings) throw new OrgError('Some items are not ticked: say why under findings.', 'invalid');
    if (p.correctiveAction && !p.correctiveDueOn) throw new OrgError('Give the corrective action a due date.', 'invalid');
    if (!checklist.length && !p.findings) throw new OrgError('Write what was reviewed under findings.', 'invalid');
    await tx.execute(sql`update property.compliance_reviews set checklist = ${JSON.stringify(checklist)}::jsonb, findings = ${p.findings || null},
      corrective_action = ${p.correctiveAction || null}, corrective_due_on = ${p.correctiveDueOn ?? null}::date, status = 'prepared', preparer = ${by}, prepared_at = now(), updated_at = now()
      where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'compliance_review', id }, 'compliance.prepared', { unticked: missing });
  });
}

/** The broker approves. With the second-person setting on, not the person who prepared it. */
export function approveComplianceReview(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [r] = await rows<{ status: string; preparer: string | null }>(tx, sql`select status, preparer from property.compliance_reviews where id = ${z.uuid().parse(id)} for update`);
    if (!r) throw new OrgError('Review not found.', 'not_found');
    if (r.status === 'approved') throw new OrgError('This review is already approved.', 'conflict');
    if (r.status !== 'prepared') throw new OrgError('The review has to be prepared first.', 'invalid');
    if (r.preparer === by && (await settingTx(tx, P.complianceSecondPerson))) throw new OrgError('A different person approves the review than the one who prepared it.', 'forbidden');
    await tx.execute(sql`update property.compliance_reviews set status = 'approved', approved_by = ${by}, approved_at = now(), updated_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'compliance_review', id }, 'compliance.approved');
  });
}

/** The corrective action from an approved review was finished. */
export function markCorrected(db: Db, tenantId: string, actor: Actor, id: string, on: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const d = z.iso.date('Enter the date it was finished.').parse(on);
    if (d > (await today(tx))) throw new OrgError('The date cannot be in the future.', 'invalid');
    const r = await tx.execute(sql`update property.compliance_reviews set corrected_on = ${d}::date, updated_at = now()
      where id = ${z.uuid().parse(id)} and corrective_action is not null and corrected_on is null returning id`);
    if (!r.length) throw new OrgError('Nothing to mark finished.', 'invalid');
    await audit(tx, tenantId, actor, { type: 'compliance_review', id }, 'compliance.corrected', { on: d });
  });
}
