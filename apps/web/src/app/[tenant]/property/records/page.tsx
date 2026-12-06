import {
  COMPLAINT_SOURCE_LABELS, COMPLAINT_SOURCES, DISPUTE_SUBJECTS, inspectionTargets, LICENSE_KINDS, LICENSE_LABELS, listAccommodations, listComplaints, listDisposals, listDisputes,
  listLegalHolds, listLicenses, listNoticeDeliveries, listSupervision, NOTICE_LABELS, NOTICES, partiesForRecords, SUPERVISION_LABELS, SUPERVISION_ROLES, teamMembers,
} from '@rental/property/server';
import { Card, CardHeader, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import {
  addAccommodationAction, assignSupervisionAction, closeComplaintAction, decideAccommodationAction, endSupervisionAction, logComplaintAction, logDisposalAction, openDisputeAction,
  placeHoldAction, recordNoticeAction, releaseHoldAction, resolveDisputeAction, respondComplaintAction, saveLicenseAction,
} from '@/server/actions/operations';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Panel } from '../panel';
import { Choose, Page, Table, Text, today, usd } from '../ui';

export const metadata = { title: 'Brokerage records' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
const Area = ({ label, name, required = true }: { label: string; name: string; required?: boolean }) => (
  <label className="flex flex-col gap-1 text-sm font-semibold">{label}<textarea name={name} rows={4} required={required} className="rounded-md border border-line p-2 font-normal" /></label>
);
const Late = ({ late, due }: { late: boolean; due: string }) => <Pill tone={late ? 'danger' : 'neutral'}>{late ? `Late, due ${due}` : `Due ${due}`}</Pill>;

export default async function RecordsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const t = ctx.tenant.id;
  const manage = ctx.can('property.manage');
  // Accommodation requests can hold health details: only brokers who decide see them (QA JG-G-05).
  const approve = ctx.can('property.approve');
  const [acc, disputes, complaints, licenses, supervision, notices, holds, disposals, team, parties, targets] = await Promise.all([
    approve ? listAccommodations(db, t) : Promise.resolve([]), listDisputes(db, t), listComplaints(db, t), listLicenses(db, t), listSupervision(db, t), listNoticeDeliveries(db, t),
    listLegalHolds(db, t), listDisposals(db, t), teamMembers(db, t), partiesForRecords(db, t), inspectionTargets(db, t),
  ]);
  const day = today(ctx.tenant.timezone);
  const properties = [...new Map(targets.units.map((u) => [u.propertyId, u.name.split(' · ')[0]!])).entries()];
  const people = parties.map((p) => <option key={p.id} value={p.id}>{p.name}{p.roles ? ` (${p.roles})` : ''}</option>);
  const sections = [...(approve ? [['accommodations', 'Accommodations']] : []), ['disputes', 'Disputes'], ['complaints', 'Complaints'], ['licenses', 'Licenses'], ['supervision', 'Supervision'], ['notices', 'Notices given'], ['holds', 'Legal holds'], ['disposals', 'Disposals']];

  return (
    <Page>
      <PageTitle title="Brokerage records" sub="The records TREC, fair housing and your counsel expect: who asked for what and when you answered, licenses and insurance, supervision, notices given, holds and destruction." />
      <nav className="flex flex-wrap gap-3 text-sm">{sections.map(([id, label]) => <a key={id} href={`#${id}`} className="text-accent-text hover:underline">{label}</a>)}</nav>

      {approve && <Card className="p-0" id="accommodations" data-testid="accommodations">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Reasonable accommodation and modification requests" sub="Fair Housing Act. Answer within the time in Settings; a broker decides. Never ask for a diagnosis." />
          {approve && (
            <Panel label="Record a request" title="Accommodation or modification request" action={addAccommodationAction.bind(null, slug)} submit="Record" testId="add-accommodation">
              <Choose label="Person" name="partyId">{people}</Choose>
              <Choose label="Kind" name="kind" defaultValue="accommodation"><option value="accommodation">Accommodation (rule or policy)</option><option value="modification">Modification (physical change)</option></Choose>
              <Area label="What was asked" name="request" />
              <Text label="Received on" name="receivedOn" type="date" defaultValue={day} />
            </Panel>
          )}
        </div>
        {acc.length === 0 ? <EmptyState title="No requests" /> : (
          <Table head={['Received', 'Person', 'Request', 'Status', '']}>
            {acc.map((a) => (
              <tr key={a.id}>
                <td className="mono">{a.receivedOn}</td>
                <td>{a.person}<div className="text-xs text-fg-3">{cap(a.kind)}{a.about ? ` · ${a.about}` : ''}</div></td>
                <td className="max-w-md">{a.request}{a.note && <div className="text-xs text-fg-3">{a.note}</div>}</td>
                <td>{['open', 'info_requested'].includes(a.status) ? <Late late={a.late} due={a.dueOn} /> : <Pill tone={a.status === 'approved' ? 'success' : 'neutral'}>{cap(a.status)}</Pill>}</td>
                <td>{approve && ['open', 'info_requested'].includes(a.status) && (
                  <Panel label="Decide" title={`Decide: ${a.person}`} sub="Approve, offer an alternative, ask for more information, or deny with the reason." action={decideAccommodationAction.bind(null, slug)} submit="Save" hidden={{ id: a.id }} variant="secondary" plus={false}>
                    <Choose label="Decision" name="status" defaultValue="approved">{(['approved', 'alternative', 'info_requested', 'denied', 'withdrawn'] as const).map((s) => <option key={s} value={s}>{cap(s)}</option>)}</Choose>
                    <Area label="Note" name="note" />
                  </Panel>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>}

      <Card className="p-0" id="disputes" data-testid="disputes">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Disputes" sub="An owner or tenant disputes a charge, payment, statement or deposit. Answer in writing within the time in Settings." />
          {manage && (
            <Panel label="Record a dispute" title="Record a dispute" action={openDisputeAction.bind(null, slug)} submit="Record" testId="open-dispute">
              <Choose label="From" name="partyId">{people}</Choose>
              <Choose label="About" name="subject" defaultValue="charge">{DISPUTE_SUBJECTS.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</Choose>
              <Choose label="Property" name="propertyId" defaultValue=""><option value="">None</option>{properties.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</Choose>
              <Text label="Amount $" name="amount" inputMode="decimal" required={false} />
              <Area label="What they say" name="summary" />
              <Text label="Received on" name="receivedOn" type="date" defaultValue={day} />
            </Panel>
          )}
        </div>
        {disputes.length === 0 ? <EmptyState title="No disputes" /> : (
          <Table head={['Received', 'From', 'About', 'Status', '']}>
            {disputes.map((d) => (
              <tr key={d.id}>
                <td className="mono">{d.receivedOn}</td>
                <td>{d.person}{d.property && <div className="text-xs text-fg-3">{d.property}</div>}</td>
                <td className="max-w-md">{cap(d.subject)}{d.amount ? ` · ${usd(d.amount)}` : ''}: {d.summary}{d.resolution && <div className="text-xs text-fg-3">{d.resolution}</div>}</td>
                <td>{d.status === 'open' ? <Late late={d.late} due={d.dueOn} /> : <Pill tone="neutral">{cap(d.status)}</Pill>}</td>
                <td>{manage && d.status === 'open' && (
                  <Panel label="Close" title="Close the dispute" sub="What was decided and told to them. A correction is made as a new entry, never by editing history." action={resolveDisputeAction.bind(null, slug)} submit="Close" hidden={{ id: d.id }} variant="secondary" plus={false}>
                    <Choose label="Outcome" name="status" defaultValue="resolved"><option value="resolved">Resolved (corrected or explained)</option><option value="rejected">Rejected</option></Choose>
                    <Area label="Resolution" name="resolution" />
                  </Panel>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" id="complaints" data-testid="complaints">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Complaints" sub="Every complaint, the response, any corrective action. A broker closes it." />
          {manage && (
            <Panel label="Log a complaint" title="Log a complaint" action={logComplaintAction.bind(null, slug)} submit="Log" testId="log-complaint">
              <Choose label="From" name="source" defaultValue="tenant">{COMPLAINT_SOURCES.map((s) => <option key={s} value={s}>{COMPLAINT_SOURCE_LABELS[s]}</option>)}</Choose>
              <Text label="Name" name="fromName" />
              <Area label="Complaint" name="summary" />
              <Text label="Received on" name="receivedOn" type="date" defaultValue={day} />
              <Choose label="Assign to" name="assignedTo" defaultValue=""><option value="">Nobody yet</option>{team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Choose>
            </Panel>
          )}
        </div>
        {complaints.length === 0 ? <EmptyState title="No complaints" /> : (
          <Table head={['Received', 'From', 'Complaint', 'Status', '']}>
            {complaints.map((c) => (
              <tr key={c.id}>
                <td className="mono">{c.receivedOn}</td>
                <td>{c.fromName}<div className="text-xs text-fg-3">{COMPLAINT_SOURCE_LABELS[c.source as keyof typeof COMPLAINT_SOURCE_LABELS]}{c.assignee ? ` · ${c.assignee}` : ''}</div></td>
                <td className="max-w-md">{c.summary}{c.response && <div className="text-xs text-fg-3">Answered {c.respondedOn}: {c.response}{c.correctiveAction ? ` · Fix: ${c.correctiveAction}` : ''}</div>}</td>
                <td>{c.status === 'open' ? <Late late={c.late} due={c.dueOn} /> : <Pill tone={c.status === 'closed' ? 'success' : 'info'}>{cap(c.status)}</Pill>}</td>
                <td className="flex justify-end gap-2">
                  {manage && c.status === 'open' && (
                    <Panel label="Respond" title={`Respond to ${c.fromName}`} action={respondComplaintAction.bind(null, slug)} submit="Save response" hidden={{ id: c.id }} variant="secondary" plus={false}>
                      <Area label="Response given" name="response" />
                      <Text label="Responded on" name="respondedOn" type="date" defaultValue={day} />
                      <Area label="Corrective action (if any)" name="correctiveAction" required={false} />
                    </Panel>
                  )}
                  {approve && c.status === 'responded' && <Panel label="Close" title="Close the complaint" sub="Someone other than the person who logged it." action={closeComplaintAction.bind(null, slug)} submit="Close" hidden={{ id: c.id }} variant="secondary" plus={false}><p className="text-sm">The response and any corrective action are kept with it.</p></Panel>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" id="licenses" data-testid="licenses">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Licenses, filings and insurance" sub="You are reminded 60 days before anything expires." />
          {manage && (
            <Panel label="Add" title="License, filing or insurance" action={saveLicenseAction.bind(null, slug)} submit="Save" testId="save-license">
              <Choose label="Kind" name="kind" defaultValue="broker_license">{LICENSE_KINDS.map((k) => <option key={k} value={k}>{LICENSE_LABELS[k]}</option>)}</Choose>
              <Text label="Holder" name="holder" placeholder="Person or company" />
              <Text label="Number or policy" name="number" required={false} />
              <Text label="Issued on" name="issuedOn" type="date" required={false} />
              <Text label="Expires on" name="expiresOn" type="date" required={false} />
              <Text label="Note" name="note" required={false} />
            </Panel>
          )}
        </div>
        {licenses.length === 0 ? <EmptyState title="Nothing recorded" /> : (
          <Table head={['Kind', 'Holder', 'Number', 'Expires', '']}>
            {licenses.map((l) => (
              <tr key={l.id}>
                <td>{LICENSE_LABELS[l.kind as keyof typeof LICENSE_LABELS] ?? l.kind}</td>
                <td>{l.holder}</td>
                <td className="mono">{l.number ?? '-'}</td>
                <td>{l.expiresOn ? <Pill tone={l.expired ? 'danger' : l.soon ? 'warning' : 'neutral'}>{l.expired ? `Expired ${l.expiresOn}` : l.expiresOn}</Pill> : '-'}</td>
                <td>{manage && (
                  <Panel label="Renew" title={`Renew: ${LICENSE_LABELS[l.kind as keyof typeof LICENSE_LABELS] ?? l.kind}`} action={saveLicenseAction.bind(null, slug)} submit="Save" hidden={{ id: l.id, kind: l.kind, holder: l.holder }} variant="secondary" plus={false}>
                    <Text label="Number or policy" name="number" required={false} defaultValue={l.number ?? ''} />
                    <Text label="Issued on" name="issuedOn" type="date" required={false} />
                    <Text label="Expires on" name="expiresOn" type="date" required={false} />
                    <Text label="Note" name="note" required={false} defaultValue={l.note ?? ''} />
                  </Panel>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" id="supervision" data-testid="supervision">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Supervision" sub="Who does what, under which licensed broker (TREC rule 535.2). A new assignment ends the previous one." />
          {approve && (
            <Panel label="Assign" title="Assign duties and supervisor" action={assignSupervisionAction.bind(null, slug)} submit="Save" testId="assign-supervision">
              <Choose label="Person" name="userId">{team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Choose>
              <Choose label="Role" name="role" defaultValue="property_manager">{SUPERVISION_ROLES.map((r) => <option key={r} value={r}>{SUPERVISION_LABELS[r]}</option>)}</Choose>
              <Choose label="Supervised by" name="supervisorUserId" defaultValue=""><option value="">Nobody (the broker)</option>{team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Choose>
              <Text label="License number" name="licenseNumber" required={false} />
              <Area label="What they may do" name="duties" />
              <Text label="Starts on" name="startsOn" type="date" defaultValue={day} />
            </Panel>
          )}
        </div>
        {supervision.length === 0 ? <EmptyState title="Nothing recorded" /> : (
          <Table head={['Person', 'Role', 'Supervised by', 'Duties', 'From', '']}>
            {supervision.map((s) => (
              <tr key={s.id} className={s.current ? undefined : 'text-fg-3'}>
                <td>{s.name}{s.licenseNumber && <div className="mono text-xs">{s.licenseNumber}</div>}</td>
                <td>{SUPERVISION_LABELS[s.role as keyof typeof SUPERVISION_LABELS] ?? s.role}</td>
                <td>{s.supervisor ?? '-'}</td>
                <td className="max-w-md">{s.duties}</td>
                <td className="mono">{s.startsOn}{s.endsOn ? ` to ${s.endsOn}` : ''}</td>
                <td>{approve && s.current && (
                  <Panel label="End" title={`End: ${s.name}`} action={endSupervisionAction.bind(null, slug)} submit="End" hidden={{ id: s.id }} variant="secondary" plus={false}>
                    <Text label="Ends on" name="endsOn" type="date" defaultValue={day} />
                  </Panel>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" id="notices" data-testid="notice-deliveries">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Notices given" sub="IABS, the Consumer Protection Notice and disclosures: to whom, how and when." />
          {manage && (
            <Panel label="Record a notice" title="Record a notice given" action={recordNoticeAction.bind(null, slug)} submit="Record" testId="record-notice">
              <Choose label="Notice" name="notice" defaultValue="iabs">{NOTICES.map((n) => <option key={n} value={n}>{NOTICE_LABELS[n]}</option>)}</Choose>
              <Text label="Given to" name="toName" />
              <Choose label="Person on file" name="partyId" defaultValue=""><option value="">None</option>{people}</Choose>
              <Choose label="How" name="method" defaultValue="email">{(['email', 'in_person', 'website', 'mail', 'portal'] as const).map((m) => <option key={m} value={m}>{cap(m)}</option>)}</Choose>
              <Text label="Given on" name="givenOn" type="date" defaultValue={day} />
              <Text label="Note" name="note" required={false} />
            </Panel>
          )}
        </div>
        {notices.length === 0 ? <EmptyState title="Nothing recorded" /> : (
          <Table head={['Given', 'Notice', 'To', 'How']}>
            {notices.map((n) => (
              <tr key={n.id}><td className="mono">{n.givenOn}</td><td>{NOTICE_LABELS[n.notice as keyof typeof NOTICE_LABELS] ?? n.notice}</td><td>{n.toName}{n.note && <div className="text-xs text-fg-3">{n.note}</div>}</td><td>{cap(n.method)}</td></tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" id="holds" data-testid="legal-holds">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Legal holds" sub="While a hold is on, its documents cannot be removed and the workspace cannot be purged. Only the business owner releases one." />
          {approve && (
            <Panel label="Place a hold" title="Place a legal hold" sub="For a claim, lawsuit, regulator inquiry or audit." action={placeHoldAction.bind(null, slug)} submit="Place hold" testId="place-hold">
              <Choose label="On" name="subject">
                <option value="workspace">The whole workspace</option>
                {properties.map(([id, name]) => <option key={id} value={`property:${id}`}>Property: {name}</option>)}
                {targets.leases.map((l) => <option key={l.id} value={`lease:${l.id}`}>Lease: {l.name}</option>)}
                {parties.map((p) => <option key={p.id} value={`party:${p.id}`}>Person: {p.name}</option>)}
              </Choose>
              <Area label="Reason" name="reason" />
            </Panel>
          )}
        </div>
        {holds.length === 0 ? <EmptyState title="No holds" /> : (
          <Table head={['Placed', 'On', 'Reason', 'Status', '']}>
            {holds.map((h) => (
              <tr key={h.id}>
                <td className="mono">{h.placedAt}</td>
                <td>{h.subject ?? cap(h.subjectType)}</td>
                <td className="max-w-md">{h.reason}{h.releaseNote && <div className="text-xs text-fg-3">Released: {h.releaseNote}</div>}</td>
                <td><Pill tone={h.releasedAt ? 'neutral' : 'danger'}>{h.releasedAt ? `Released ${h.releasedAt}` : 'On hold'}</Pill></td>
                <td>{!h.releasedAt && ctx.role !== 'owner' && <span className="text-xs text-fg-3">Only the business owner can release</span>}{approve && ctx.role === 'owner' && !h.releasedAt && (
                  <Panel label="Release" title="Release the hold" sub="Only the business owner can. Say why (e.g. case closed, counsel's letter)." action={releaseHoldAction.bind(null, slug)} submit="Release" hidden={{ id: h.id }} variant="secondary" plus={false}>
                    <Area label="Why" name="note" />
                  </Panel>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="p-0" id="disposals" data-testid="disposals">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-2">
          <CardHeader title="Record destruction log" sub="Texas brokers keep records for at least 4 years. Destruction is refused for newer records and while a hold is on." />
          {approve && (
            <Panel label="Log a disposal" title="Log destroyed records" action={logDisposalAction.bind(null, slug)} submit="Log" testId="log-disposal">
              <Text label="What" name="what" placeholder="e.g. 2019 paper lease files, box 4" />
              <Text label="Records from" name="recordsFrom" type="date" required={false} />
              <Text label="Records to" name="recordsTo" type="date" required={false} />
              <Choose label="How" name="method" defaultValue="shredded">{(['shredded', 'deleted', 'returned', 'other'] as const).map((m) => <option key={m} value={m}>{cap(m)}</option>)}</Choose>
              <Text label="On" name="disposedOn" type="date" defaultValue={day} />
              <Text label="Witness" name="witness" required={false} />
            </Panel>
          )}
        </div>
        {disposals.length === 0 ? <EmptyState title="Nothing destroyed" /> : (
          <Table head={['On', 'What', 'Records', 'How', 'By']}>
            {disposals.map((d) => (
              <tr key={d.id}><td className="mono">{d.disposedOn}</td><td>{d.what}</td><td className="mono">{d.recordsFrom ?? '?'} to {d.recordsTo ?? '?'}</td><td>{cap(d.method)}</td><td>{d.by}{d.witness ? `, witness ${d.witness}` : ''}</td></tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
