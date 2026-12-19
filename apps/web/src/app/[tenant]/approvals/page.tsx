import { listApprovals, type ApprovalStatus } from '@rental/platform';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ApprovalsView, type ApprovalRow } from './approvals-view';

export const metadata = { title: 'Approvals' };

const VIEWS = ['pending', 'approved', 'rejected', 'expired'] as const;

export default async function ApprovalsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ show?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'approvals.decide');
  const show: ApprovalStatus = (VIEWS as readonly string[]).includes(sp.show ?? '') ? (sp.show as ApprovalStatus) : 'pending';
  const rows = await listApprovals(db, ctx.tenant.id, { status: show, limit: 200 });
  const data: ApprovalRow[] = rows.map((r) => {
    const by = r.requestedBy as { kind: string; id: string | null; name?: string };
    return {
      id: r.id,
      number: r.number,
      kind: r.kind,
      title: r.title,
      reason: r.reason,
      status: r.status,
      requiredRole: r.requiredRole,
      requestedBy: by.name ?? (by.kind === 'agent' ? 'AI agent' : by.kind === 'system' ? 'System' : 'A team member'),
      requestedByAgent: by.kind === 'agent',
      mine: by.kind === 'user' && by.id === ctx.user.id,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      diff: r.diff ? JSON.stringify(r.diff, null, 2) : null,
      command: r.command ? (r.command as { name: string }).name : null,
      evidence: (r.evidence as { label: string; value?: string }[]) ?? [],
    };
  });
  return <ApprovalsView slug={slug} show={show} rows={data} canDecide={!ctx.readOnly} timezone={ctx.tenant.timezone} />;
}
