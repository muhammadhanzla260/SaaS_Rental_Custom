import Link from 'next/link';
import { editableFormKey, FORM_STAGE_LABELS, formFits, formFitsSubject, SIGNER_ROLE_LABELS, signingWhatsappText, whatsappLink } from '@rental/property';
import { formDetails, leaseDisclosuresPending, listDocuments, signCodeRequired, listFormTemplates, packetHistory, packetsFor, requiredForms, signerLink, subjectUse, type FormSubject } from '@rental/property/server';
import { Card, CardHeader, Notice, Pill } from '@rental/ui';
import { leadUseAction, sendPacketAction, signedElsewhereAction, voidPacketAction } from '@/server/actions/forms';
import { requirePermission } from '@/server/context';
import { db } from '@/server/db';
import { ActionForm } from './action-form';
import { FilePick } from './file-pick';
import { Panel } from './panel';
import { SendFormsFields } from './send-forms-fields';
import { Choose, Table, Text } from './ui';

/** Who signs first from each place, and the details that hold their name and phone. */
const FIRST: Record<FormSubject['type'], { name: string; phone: string; who: string }> = {
  lease: { name: 'tenant.name', phone: 'tenant.phone', who: 'the tenant' }, application: { name: 'applicant.name', phone: 'applicant.phone', who: 'the applicant' },
  owner_lead: { name: 'owner.name', phone: 'owner.phone', who: 'the owner' }, property: { name: 'owner.name', phone: 'owner.phone', who: 'the owner' },
};
const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;

type Tone = 'success' | 'warning' | 'neutral' | 'danger' | 'info';
const REQ: Record<string, [Tone, string]> = { signed: ['success', 'Signed'], uploaded: ['success', 'Signed elsewhere'], given: ['success', 'Given'], sent: ['warning', 'Waiting'], missing: ['danger', 'Not signed'] };
const PACKET: Record<string, [Tone, string]> = { sent: ['warning', 'Waiting for signatures'], completed: ['success', 'Signed by everyone'], declined: ['danger', 'Declined'], void: ['neutral', 'Cancelled'] };
const SIGNER: Record<string, [Tone, string]> = { waiting: ['neutral', 'Signs after the others'], sent: ['warning', 'Link sent'], signed: ['success', 'Signed'], declined: ['danger', 'Declined'], void: ['neutral', 'Cancelled'] };
const EVENT: Record<string, string> = {
  sent: 'Link sent', viewed: 'Opened the link', code_sent: 'Email code sent', code_failed: 'Wrong email code', code_verified: 'Email code checked', consented: 'Agreed to sign electronically', signed: 'Signed', declined: 'Declined',
  completed: 'Everyone signed', voided: 'Cancelled', reminded: 'Reminder sent', downloaded: 'Downloaded',
};

/** What each kind of page is called, who signs first, and the print link's query. */
const SUBJECT: Record<FormSubject['type'], { what: string; first: string; query: string; title: string }> = {
  lease: { what: 'lease', first: 'The tenant signs first', query: 'lease', title: 'Lease papers' },
  owner_lead: { what: 'owner', first: 'The owner signs first', query: 'owner', title: 'Management agreement' },
  application: { what: 'application', first: 'The applicant signs first', query: 'application', title: 'Application papers' },
  property: { what: 'home and its owner', first: 'The owner signs first', query: 'property', title: 'Owner papers' },
};

/** The forms of a lease, an owner, an application or a home: what is required, what was sent, and sending more. */
export async function FormsSection({ slug, tenantId, subject, manage, title, testId = 'forms-section' }: { slug: string; tenantId: string; subject: FormSubject; manage: boolean; title: string; testId?: string }) {
  // The team member, for the signers' links and the buttons (a read-only view gets neither).
  const ctx = manage ? await requirePermission(slug, 'property.manage').catch(() => null) : null;
  const stage = subject.type === 'lease' ? 'lease' : subject.type === 'owner_lead' ? 'owner' : null;
  const S = SUBJECT[subject.type];
  const [leaseRequired, moveIn, packets, library, docs, use, disclosuresPending] = await Promise.all([
    requiredForms(db, tenantId, subject), subject.type === 'lease' ? requiredForms(db, tenantId, subject, { stage: 'move_in' }) : Promise.resolve([]),
    packetsFor(db, tenantId, subject), listFormTemplates(db, tenantId),
    listDocuments(db, tenantId, { subjectType: subject.type, subjectId: subject.id }), subjectUse(db, tenantId, subject),
    subject.type === 'lease' ? leaseDisclosuresPending(db, tenantId) : Promise.resolve(0),
  ]);
  const required = [...leaseRequired.map((r) => ({ ...r, step: stage })), ...moveIn.map((r) => ({ ...r, step: 'move_in' as const }))];
  // Only the forms for this kind of home: a house is not offered the commercial lease.
  // An owner lead not yet marked residential or commercial: nothing is ticked for them until the team chooses (QA AM-07).
  const unchosen = use === null;
  // ...and only the kinds of form that belong here (QA DR-11).
  const here = library.filter((f) => (f.kind !== 'notice' || f.catalogKey !== 'trec_cn') && formFitsSubject(f, subject.type));
  const forms = here.filter((f) => !use || formFits(f.catalogKey, use));
  const hidden = here.length - forms.length;
  // What has to happen before anything is sent from here, said up front with the way to do it (QA DR-02, DR-07).
  const blocked = unchosen || disclosuresPending > 0;
  const suggested = (f: (typeof forms)[number]) => unchosen ? false : subject.type === 'application' ? f.kind === 'application' : subject.type === 'property' ? f.kind === 'owner_agreement'
    : f.requiredFor === stage && open.some((r) => r.templateId === f.id);
  const pdfs = docs.filter((d) => d.mime === 'application/pdf' && !d.title.startsWith('Signature certificate') && !d.title.endsWith('(signed)'));
  const open = required.filter((r) => r.status === 'missing');
  const [details, codeByEmail] = ctx ? await Promise.all([formDetails(db, tenantId, ctx.actor, subject).catch(() => ({} as Record<string, string>)), signCodeRequired(db, tenantId)]) : [{} as Record<string, string>, true];
  const first = FIRST[subject.type];
  const links = new Map<string, string>();
  const histories = new Map<string, Awaited<ReturnType<typeof packetHistory>>>();
  if (ctx) {
    for (const p of packets.slice(0, 5)) {
      histories.set(p.id, await packetHistory(db, tenantId, p.id));
      if (p.status !== 'sent') continue;
      for (const s of p.signers.filter((x) => x.status === 'sent')) {
        const url = await signerLink(db, tenantId, ctx.actor, s.id).catch(() => null);
        if (url) links.set(s.id, url);
      }
    }
  }

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid={testId}>
      <CardHeader title={title} sub={`Forms from your library, filled from this ${S.what}: sent to sign online, or printed to sign on paper. Each signer checks their email with a code; the signed copies carry a certificate and a fingerprint anyone can check.${use === 'commercial' ? ' A commercial property: the commercial forms are offered.' : ''}`} />
      {unchosen && (
        <Notice kind="warning">
          <span className="block font-semibold">Is this property residential or commercial?</span>
          It decides which forms the owner signs. Nothing can be sent until you choose.
          {ctx && (
            <span className="mt-2 flex flex-wrap gap-2" data-testid="choose-use">
              {(['residential', 'commercial'] as const).map((u) => (
                <ActionForm key={u} action={leadUseAction.bind(null, slug)} hidden={{ id: subject.id, use: u }} submit={u === 'residential' ? 'Residential (a home)' : 'Commercial (office, retail, warehouse)'} variant="secondary" size="md" />
              ))}
            </span>
          )}
        </Notice>
      )}
      {disclosuresPending > 0 && (
        <div data-testid="disclosures-pending"><Notice kind="warning">
          <span className="block font-semibold">Before you send lease papers: approve your lease disclosures</span>
          The tenant ticks each lease disclosure when they sign, and {disclosuresPending === 1 ? 'one still has' : `${disclosuresPending} still have`} the starting wording. Have your lawyer approve the wording, then put it in. Printing to sign on paper works now.
          <Link href={`/${slug}/leasing#disclosures`} className="mt-2 inline-flex min-h-11 items-center rounded-md bg-accent px-3 font-semibold text-white">Open the disclosures</Link>
        </Notice></div>
      )}

      {required.length > 0 && (
        <div data-testid="required-forms">
          <Table head={['Required form', 'Status']} fit>
            {required.map((r) => (
              <tr key={`${r.step}:${r.familyId}`} data-testid="required-form">
                <td><Link href={`/${slug}/forms/${r.templateId}`} className="hover:underline">{r.name}</Link>{r.step === 'move_in' && <span className="ml-1 text-xs text-fg-3">({FORM_STAGE_LABELS.move_in})</span>}</td>
                <td><Pill tone={REQ[r.status]![0]}>{REQ[r.status]![1]}</Pill>{r.detail && <span className="ml-2 text-xs text-fg-3">{r.detail}</span>}
                  {r.documentId && <a href={`/${slug}/documents/${r.documentId}`} target="_blank" rel="noopener" className="ml-2 text-xs text-accent-text hover:underline">Open</a>}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      {required.length === 0 && forms.length === 0 && (
        <Notice kind="info">No forms yet. <Link href={`/${slug}/forms`} className="font-semibold underline">Add your forms</Link> (the TREC notices, your zipForm forms) to send them from here.</Notice>
      )}

      {packets.map((p) => (
        <div key={p.id} id={`packet-${p.id}`} className="flex scroll-mt-20 flex-col gap-2 rounded-lg border border-subtle p-4" data-testid="packet">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">{p.title} <span className="font-normal text-fg-3">· {p.number} · sent {p.sentAt}</span></span>
            <Pill tone={p.expired ? 'danger' : PACKET[p.status]![0]}>{p.expired ? 'Link expired' : PACKET[p.status]![1]}</Pill>
          </div>
          <ul className="flex flex-col gap-1 text-sm">
            {p.documents.map((d) => (
              <li key={d.id}>{d.title}{d.signedDocumentId && <> · <a href={`/${slug}/documents/${d.signedDocumentId}`} target="_blank" rel="noopener" className="text-accent-text hover:underline">signed copy</a></>}</li>
            ))}
          </ul>
          {/* A list, not a table: on a phone each signer is one block, with their buttons under them. */}
          <ul className="flex flex-col divide-y divide-subtle rounded-lg border border-subtle">
            {p.signers.map((s) => (
              <li key={s.id} data-testid="packet-signer" className="flex flex-col gap-2 p-3 text-sm sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
                <div className="min-w-0 sm:basis-56">{s.name}<span className="block text-xs text-fg-3">{SIGNER_ROLE_LABELS[s.role]} · {s.email}{s.viaWhatsapp ? ' · link shared on WhatsApp' : ''}</span></div>
                <div><Pill tone={SIGNER[s.status]![0]}>{SIGNER[s.status]![1]}</Pill>
                  <span className="block text-xs text-fg-3">{s.signedAt ? `Signed ${s.signedAt}${s.verified ? ', email checked' : ''}` : s.viewedAt ? `Opened ${s.viewedAt}` : ''}{s.declineReason ? `: ${s.declineReason}` : ''}</span></div>
                <div>{links.get(s.id) && (
                  <div className="flex flex-col items-start gap-1">
                    {s.role !== 'agent' && (
                      <a href={whatsappLink(s.phone, signingWhatsappText({ firstName: firstName(s.name), business: ctx!.tenant.name, title: p.title, link: links.get(s.id)!, codeByEmail }))}
                        target="_blank" rel="noopener" className={`inline-flex min-h-11 items-center rounded-md px-3 text-sm font-semibold ${s.viaWhatsapp ? 'bg-accent text-white' : 'border border-subtle hover:bg-surface-2'}`} data-testid="send-whatsapp">
                        {s.viaWhatsapp ? 'Send on WhatsApp' : 'Also send on WhatsApp'}
                      </a>
                    )}
                    {s.role !== 'agent' && !s.phone && <span className="text-xs text-fg-3">No phone on file: choose them in WhatsApp.</span>}
                    <details><summary className="flex min-h-11 cursor-pointer items-center text-sm text-accent-text">Copy the link</summary>
                      <input readOnly value={links.get(s.id)} aria-label={`${s.name}'s signing link`} className="mono mt-1 h-11 w-full max-w-72 rounded-md border border-control bg-surface-2 px-2 text-xs" />
                      <span className="block text-xs text-fg-3">Their own private link: send it only to them.</span>
                    </details>
                  </div>
                )}</div>
              </li>
            ))}
          </ul>
          {histories.get(p.id) && (
            <details className="text-sm"><summary className="cursor-pointer text-fg-2">History</summary>
              <ul className="mt-2 flex flex-col gap-0.5 text-xs text-fg-3">
                {histories.get(p.id)!.map((e, i) => <li key={i}>{e.at} · {EVENT[e.event] ?? e.event}{e.who ? ` · ${e.who}` : ''}{e.ip ? ` · ${e.ip}` : ''}</li>)}
              </ul>
            </details>
          )}
          {ctx && p.status === 'sent' && (
            <div><Panel label="Cancel" title={`Cancel ${p.number}`} sub="Open links stop working. Nothing already signed is undone; you can send the forms again." action={voidPacketAction.bind(null, slug)} submit="Cancel the packet" hidden={{ id: p.id }} variant="secondary" plus={false} testId="void-packet">
              <Text label="Why" name="reason" placeholder="Wrong rent amount" />
            </Panel></div>
          )}
        </div>
      ))}

      {ctx && (forms.length > 0 || pdfs.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {!blocked && <Panel label="Send or print forms" title="Send or print forms" sub={`Each form is filled from this ${S.what}: check the details, see the filled copy, then send it by email or on WhatsApp, or print it. ${S.first}, then you.`}
            action={sendPacketAction.bind(null, slug)} submit="Send" hidden={{ subjectType: subject.type, subjectId: subject.id }} testId="send-packet">
            <SendFormsFields slug={slug} subjectType={subject.type} subjectId={subject.id} pdfs={pdfs.map((d) => ({ id: d.id, title: d.title }))}
              forms={forms.map((f) => ({ id: f.id, name: f.name, suggested: suggested(f), reviewed: f.reviewed,
                note: f.requiredFor && f.requiredFor === stage ? 'required' : f.requiredFor === 'move_in' && subject.type === 'lease' ? 'at move-in' : null,
                keys: [...new Set(Object.values(f.mapping))].filter(editableFormKey) }))}
              details={Object.fromEntries(Object.entries(details).filter(([k]) => editableFormKey(k)))}
              whatsappTo={{ name: details[first.name] || first.who, phone: !!details[first.phone] }} defaultTitle={S.title}
              hiddenNote={hidden > 0 ? `${hidden} form${hidden === 1 ? '' : 's'} for ${use === 'commercial' ? 'residential' : 'commercial'} homes not shown. A home is marked residential or commercial ${subject.type === 'owner_lead' ? 'under Contact and property' : 'under Properties'}.` : null} />
          </Panel>}
          {forms.length > 0 && (
            <details className="group open:basis-full" data-testid="print-forms">
              <summary className="inline-flex cursor-pointer items-center rounded-md border border-subtle px-3 py-1.5 text-sm font-semibold hover:bg-surface-2">Print to sign on paper</summary>
              <div className="mt-2 flex flex-col gap-1.5 rounded-lg border border-subtle p-3 text-sm">
                <span className="text-fg-3">Each opens filled from this {S.what} and locked, ready to print. Once it is signed, upload it with &ldquo;Signed elsewhere&rdquo; so it counts.</span>
                {forms.map((f) => f.reviewed
                  ? <a key={f.id} href={`/${slug}/forms/${f.id}/print?${S.query}=${subject.id}`} target="_blank" rel="noopener" className="font-semibold text-accent-text hover:underline" data-testid="print-form">{f.name}</a>
                  : <span key={f.id} className="text-fg-3">{f.name} <Link href={`/${slug}/forms/${f.id}`} className="text-xs text-warning hover:underline">(check its boxes under Forms first)</Link></span>)}
              </div>
            </details>
          )}
          {forms.length > 0 && (
            <Panel label="Signed elsewhere" title="Upload a form signed elsewhere" sub="Printed and signed on paper, or signed in zipForm and Authentisign or another e-sign tool: upload the signed copy and it counts for that form. Rent Hatch does not check the copy: it is your office's word, and the upload is recorded with your name." action={signedElsewhereAction.bind(null, slug)} submit="Upload"
              hidden={{ subjectType: subject.type, subjectId: subject.id }} variant="secondary" plus={false} testId="signed-elsewhere">
              <Choose label="Which form" name="family">{forms.map((f) => <option key={f.familyId} value={f.familyId}>{f.name}{f.requiredFor && f.requiredFor === stage ? ' (required)' : ''}</option>)}</Choose>
              <FilePick name="file" label="The signed copy" button="Choose the file" accept="application/pdf,image/*" required />
              <Text label="Title" name="title" required={false} />
              {subject.type === 'lease' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="shareTenant" defaultChecked /> The tenant can see it in their portal</label>}
            </Panel>
          )}
        </div>
      )}
    </Card>
  );
}
