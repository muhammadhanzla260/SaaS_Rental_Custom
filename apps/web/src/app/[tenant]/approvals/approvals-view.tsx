'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button, Card, EmptyState, Field, FilterChips, Modal, PageTitle, Pill, Textarea, useToast, type Tone } from '@/components/kit';
import { decideApprovalAction } from '@/server/actions/approvals';

export type ApprovalRow = {
  id: string;
  number: string;
  kind: string;
  title: string;
  reason: string;
  status: string;
  requiredRole: string | null;
  requestedBy: string;
  requestedByAgent: boolean;
  mine: boolean;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
  diff: string | null;
  command: string | null;
  evidence: { label: string; value?: string }[];
};

const KIND_LABEL: Record<string, string> = {
  rule: 'Booking rule',
  agent_action: 'Agent action',
  override: 'Override',
  setting_publish: 'Settings change',
  rule_publish: 'Rule change',
};

const STATUS_TONE: Record<string, Tone> = { pending: 'warning', approved: 'success', rejected: 'danger', expired: 'neutral', cancelled: 'neutral' };

export function ApprovalsView({ slug, show, rows, canDecide, timezone }: { slug: string; show: string; rows: ApprovalRow[]; canDecide: boolean; timezone: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [rejecting, setRejecting] = useState<ApprovalRow | null>(null);
  const [note, setNote] = useState('');
  const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  function decide(row: ApprovalRow, decision: 'approved' | 'rejected', why?: string) {
    start(async () => {
      const r = await decideApprovalAction(slug, { id: row.id, decision, note: why });
      if (!r.ok) {
        toast(r.error, 'error');
        return;
      }
      toast(r.message && r.message.includes('could not') ? r.message : `${row.number} ${decision}`, r.message?.includes('could not') ? 'error' : 'ok');
      setRejecting(null);
      setNote('');
      router.refresh();
    });
  }

  return (
    <main id="main" className="mx-auto flex w-full max-w-[960px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle
        title="Approvals"
        sub="Requests that need a person: booking rules, overrides, settings changes and agent actions. Each shows exactly what will happen if you approve it."
      />
      <FilterChips
        label="Show"
        value={show}
        chips={[
          { value: 'pending', label: 'Waiting', href: `/${slug}/approvals` },
          { value: 'approved', label: 'Approved', href: `/${slug}/approvals?show=approved` },
          { value: 'rejected', label: 'Rejected', href: `/${slug}/approvals?show=rejected` },
          { value: 'expired', label: 'Expired', href: `/${slug}/approvals?show=expired` },
        ]}
      />
      {rows.length === 0 ? (
        <EmptyState title={show === 'pending' ? 'Nothing is waiting for you' : 'No requests here yet'} sub={show === 'pending' ? 'New requests appear here as soon as a rule or an agent asks for one.' : undefined} />
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.id}>
              <Card className="flex flex-col gap-3 p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="mono text-[12px] text-fg-3">
                      {r.number} · {KIND_LABEL[r.kind] ?? r.kind} · {when(r.createdAt)}
                    </p>
                    <h2 className="mt-0.5 text-base font-semibold text-fg">{r.title}</h2>
                    <p className="mt-1 text-sm text-fg-2">{r.reason}</p>
                  </div>
                  <Pill tone={STATUS_TONE[r.status] ?? 'neutral'}>{r.status === 'pending' ? 'Waiting' : r.status[0]!.toUpperCase() + r.status.slice(1)}</Pill>
                </div>
                <p className="text-[13px] text-fg-2">
                  Asked by {r.requestedBy}
                  {r.requestedByAgent && ' (acting under its job charter)'}
                  {r.requiredRole && ` · needs ${/^[aeiou]/.test(r.requiredRole) ? 'an' : 'a'} ${r.requiredRole} or above`}
                </p>
                {r.evidence.length > 0 && (
                  <dl className="grid gap-x-4 gap-y-1 text-[13px] sm:grid-cols-[max-content_1fr]">
                    {r.evidence.map((e, i) => (
                      <div key={i} className="contents">
                        <dt className="text-fg-3">{e.label}</dt>
                        <dd className="text-fg">{e.value ?? '—'}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {(r.command || r.diff) && (
                  <details className="rounded-[var(--radius-control)] bg-sunken px-3 py-2 text-[13px]">
                    <summary className="cursor-pointer font-semibold text-fg">What approving does{r.command ? `: ${r.command}` : ''}</summary>
                    {r.diff && <pre className="mono mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-[12px] text-fg-2">{r.diff}</pre>}
                  </details>
                )}
                {r.decidedAt && (
                  <p className="text-[13px] text-fg-2">
                    Decided {when(r.decidedAt)}
                    {r.decisionNote && `: “${r.decisionNote}”`}
                  </p>
                )}
                {r.status === 'pending' && canDecide && (
                  <div className="flex flex-wrap gap-2">
                    {r.mine ? (
                      <p className="text-[13px] text-fg-3">You asked for this, so someone else has to decide it.</p>
                    ) : (
                      <>
                        <Button size="sm" pending={pending} onClick={() => decide(r, 'approved')}>
                          Approve
                        </Button>
                        <Button size="sm" variant="secondary" disabled={pending} onClick={() => setRejecting(r)}>
                          Reject
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title={`Reject ${rejecting?.number ?? ''}`}
        sub="The requester sees your reason."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button variant="danger" pending={pending} disabled={!note.trim()} onClick={() => rejecting && decide(rejecting, 'rejected', note)}>
              Reject
            </Button>
          </>
        }
      >
        <Field label="Reason" htmlFor="reject-note">
          <Textarea id="reject-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        </Field>
      </Modal>
    </main>
  );
}
