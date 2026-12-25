/**
 * Signing packets: Rent Hatch's own e-signature. One or more documents (filled forms from the library, or
 * documents uploaded to the lease or owner) go to one or more signers, in order: the tenant or owner first,
 * then the agent who signs for the brokerage. Each signer gets a private link, proves the email is theirs
 * with a one-time code, agrees to sign electronically (the consent text is kept), and signs by typing
 * their name. When the last person signs, each document gets its signed copy: the form filled with the
 * data frozen when it was sent, the signatures, and a signature page with the full history. Every copy's
 * fingerprint is kept, so anyone can check a copy at /sign/verify.
 *
 * The engine is behind one shape (createPacket ... signed copies), so another signing service (DocuSign,
 * Dropbox Sign, Authentisign) can be added as a provider without changing the screens or the steps.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { type Actor, audit, enqueueMessage, getFile, OrgError, readFileBytes, storeFile } from '@rental/platform';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import type { Db, Tx } from '../db';
import { cleanFormEdits, type FormKind, initialsOf, parseBox, REGULATOR_FORMS, SEND_CHANNELS, type SendChannel, SIGNER_ROLE_LABELS, type SignerRole, TREC_LINK_LABELS } from '../domain/forms';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { associationAccessTx, fillPdf, type FormMapping, type FormSubject, formsBlockTx, formValuesTx, unprintable } from './forms';
import { acknowledge, leaseDisclosuresTx } from './applications';
import { PLACEHOLDER_MARK } from './owner-agreements';
import { appUrl, notifyApproversTx, slugOf } from './notices';
import { nextStepsTx } from './owner-agreements';
import { leadUseMissingTx, moveOwnerLeadTx } from './owner-leads';
import { recordLeadIabsTx } from './onboarding';
import { renderPdf } from './pdf';
import { run } from './run';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const sha = (b: Buffer | Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const seal = (tenantId: string, id: string) => `sign-link:${tenantId}:${id}`;
const linkOf = (token: string) => `${appUrl()}/sign/p/${token}`;
const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

/** What a signer agrees to before signing electronically (US ESIGN Act). Kept word for word with each signature. */
export const ESIGN_CONSENT = [
  'I agree to receive and sign these documents electronically, and that my electronic signature is as binding as my handwritten signature.',
  'I can ask for a paper copy at no charge, and I can withdraw this consent before I sign by contacting the sender; withdrawing does not undo documents already signed.',
  'To read and keep these documents I need a device that opens PDF files and an email address that receives messages from the sender. I will keep a copy of what I sign.',
].join(' ');

const CODE_MINUTES = 15;
const CODE_TRIES = 5;
/** Wrong codes across all codes in an hour before the link rests for an hour (QA QM-F-09). */
const HOUR_TRIES = 10;
const DOC_KIND: Record<FormKind, 'lease' | 'agreement' | 'notice' | 'other'> = { lease: 'lease', owner_agreement: 'agreement', application: 'other', addendum: 'lease', notice: 'notice', other: 'other' };

type Signer = { id: string; sort: number; role: SignerRole; party_id: string | null; user_id: string | null; name: string; email: string; status: string; sealed: string | null; signed_at: string | null };

async function event(tx: Tx, tenantId: string, packetId: string, signerId: string | null, kind: string, extra: { ip?: string | null; agent?: string | null; detail?: Record<string, unknown> } = {}) {
  // The real clock, not the transaction's start: events in one step keep their order.
  await tx.execute(sql`insert into property.packet_events (tenant_id, packet_id, signer_id, event, ip, agent, detail, at)
    values (${tenantId}, ${packetId}, ${signerId}, ${kind}, ${extra.ip ?? null}, ${extra.agent?.slice(0, 400) ?? null}, ${JSON.stringify(extra.detail ?? {})}::jsonb, clock_timestamp())`);
}

/** The TREC links for emails and signing pages, when the workspace shows them. */
async function noticesTextTx(tx: Tx): Promise<string> {
  if (!(await settingTx(tx, P.trecNotices))) return '';
  const own = await settingTx(tx, P.iabsUrl);
  const [iabs] = own ? [] : await rows(tx, sql`select 1 from property.form_templates where catalog_key = 'trec_iabs' and active`);
  const iabsUrl = own || (iabs ? `${appUrl()}/sign/iabs/${await slugOf(tx)}` : '');
  return [iabsUrl ? `${TREC_LINK_LABELS.iabs}: ${iabsUrl}` : '', `${TREC_LINK_LABELS.cn}: ${await settingTx(tx, P.consumerNoticeUrl)}`].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------- sending

/** The office page a packet is about, for its notices. */
const subjectPath = (type: string, id: string) => (type === 'lease' ? `/leasing/leases/${id}` : type === 'application' ? `/leasing/applications/${id}` : type === 'property' ? '/properties' : `/owner-leads/${id}`);

const createSchema = z.object({
  subjectType: z.enum(['lease', 'owner_lead', 'application', 'property']),
  subjectId: z.uuid(),
  /** Forms from the library, filled from the lease or owner. */
  templateIds: z.array(z.uuid()).max(20).default([]),
  /** Documents already on the lease or owner (a lease exported from zipForm, an addendum). */
  documentIds: z.array(z.uuid()).max(20).default([]),
  /** The agent signs too, for the brokerage, after the others. */
  agentSigns: z.boolean().default(true),
  title: z.string().trim().max(200).nullish(),
  /** Details the team checked and changed before sending (the rent, a date, a name): used in place of what was on file. */
  values: z.record(z.string(), z.string()).default({}),
  /** How the first signers get their link: emailed by Rent Hatch, or shared by the team on WhatsApp. */
  channel: z.enum(SEND_CHANNELS).default('email'),
});

const isStartingWording = (x: { body: string }) => /\[\s*placeholder\s+wording/i.test(x.body) || x.body.includes(PLACEHOLDER_MARK);

/** How many lease disclosures still have their starting wording: lease papers wait for them (shown before sending, QA DR-02). */
export function leaseDisclosuresPending(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => (await leaseDisclosuresTx(tx, tenantId)).filter(isStartingWording).length);
}

/** Send documents to sign. Returns the packet id. The first signers are emailed their private link now. */
export function createPacket(db: Db, tenantId: string, actor: Actor, input: z.input<typeof createSchema>) {
  const d = createSchema.parse(input);
  if (!d.templateIds.length && !d.documentIds.length) throw new OrgError('Choose at least one form or document to sign.', 'invalid');
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const subject: FormSubject = { type: d.subjectType, id: d.subjectId };
    const onFile = await formValuesTx(tx, tenantId, actor, subject);
    const { propertyId } = onFile;
    // What the team typed over wins; what they left as it was stays as on file.
    const edits = cleanFormEdits(d.values);
    const changed = Object.keys(edits).filter((k) => edits[k] !== (onFile.values[k] ?? ''));
    const values: Record<string, string> = { ...onFile.values, ...edits };
    const [home] = propertyId ? await rows<{ flood: unknown }>(tx, sql`select flood from property.properties where id = ${propertyId}`) : [];
    const flood = !!home?.flood;

    // Who signs: the tenant or the owner, then (if asked) the agent sending it.
    const people: { role: SignerRole; party_id: string | null; user_id: string | null; name: string; email: string | null; sort: number }[] = [];
    let label: string;
    // One send at a time for a lease or owner: a double click waits here, then finds the first packet below.
    await tx.execute(subject.type === 'lease' ? sql`select 1 from property.leases where id = ${subject.id} for update`
      : subject.type === 'application' ? sql`select 1 from property.applications where id = ${subject.id} for update`
      : subject.type === 'property' ? sql`select 1 from property.properties where id = ${subject.id} for update`
      : sql`select 1 from property.owner_leads where id = ${subject.id} for update`);
    if (subject.type === 'lease') {
      const [l] = await rows<{ party: string; name: string; email: string | null; number: string; status: string; address: string }>(tx, sql`select l.tenant_party_id as party, c.display_name as name, c.email::text as email, l.number, l.status,
        p.line1 as address from property.leases l join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where l.id = ${subject.id}`);
      if (!l) throw new OrgError('Lease not found.', 'not_found');
      if (l.status !== 'active' && l.status !== 'draft') throw new OrgError('This lease is closed.', 'invalid');
      people.push({ role: 'tenant', party_id: l.party, user_id: null, name: l.name, email: l.email, sort: 0 });
      label = `Lease forms for ${l.address}`;
      // Lease papers that the landlord signs too go to the home's owner after the tenant (QA JG-F-01).
      const roles = await rows<{ r: string }>(tx, sql`select distinct unnest(signer_roles) as r from property.form_templates where id = any(${`{${d.templateIds.join(',')}}`}::uuid[])`);
      if (roles.some((x) => x.r === 'owner')) {
        const [o] = await rows<{ party: string; name: string; email: string | null }>(tx, sql`select c.id as party, c.display_name as name, c.email::text as email
          from property.leases l join property.ownership_sets s on s.property_id = l.property_id and s.tenant_id = l.tenant_id and s.effective @> current_date
          join property.ownership_shares x on x.ownership_set_id = s.id and x.tenant_id = s.tenant_id join public.customers c on c.id = x.owner_party_id and c.tenant_id = x.tenant_id
          where l.id = ${subject.id} order by x.share_bp desc, c.display_name limit 1`);
        if (!o) throw new OrgError('These papers need the owner\'s signature, and this home has no owner on file. Add the owner to the home first.', 'invalid');
        people.push({ role: 'owner', party_id: o.party, user_id: null, name: o.name, email: o.email, sort: 1 });
      }
      // The disclosures the tenant ticks while signing must have their final wording (QA DR-F-03).
      if ((await leaseDisclosuresTx(tx, tenantId)).some(isStartingWording)) {
        throw new OrgError('The lease disclosures still have their starting wording. Have your lawyer approve them, then put the final wording under Leasing, Disclosures, before sending lease papers.', 'invalid');
      }
    } else if (subject.type === 'application') {
      // The applicant signs the application form (Texas REALTORS TXR-2003, or the commercial one).
      const [a] = await rows<{ party: string; name: string; email: string | null; status: string; address: string }>(tx, sql`select a.party_id as party, c.display_name as name, c.email::text as email, a.status,
        p.line1 as address from property.applications a join public.customers c on c.id = a.party_id and c.tenant_id = a.tenant_id join property.properties p on p.id = a.property_id and p.tenant_id = a.tenant_id where a.id = ${subject.id}`);
      if (!a) throw new OrgError('Application not found.', 'not_found');
      if (a.status === 'withdrawn' || a.status === 'denied') throw new OrgError('This application is closed.', 'invalid');
      people.push({ role: 'tenant', party_id: a.party, user_id: null, name: a.name, email: a.email, sort: 0 });
      label = `Application papers for ${a.address}`;
    } else if (subject.type === 'property') {
      // An owner already on the books: a new listing agreement, a renewal. The home's main owner signs.
      const [o] = await rows<{ party: string; name: string; email: string | null; address: string }>(tx, sql`select c.id as party, c.display_name as name, c.email::text as email, p.line1 as address
        from property.properties p join property.ownership_sets s on s.property_id = p.id and s.tenant_id = p.tenant_id and s.effective @> current_date
        join property.ownership_shares x on x.ownership_set_id = s.id and x.tenant_id = s.tenant_id join public.customers c on c.id = x.owner_party_id and c.tenant_id = x.tenant_id
        where p.id = ${subject.id} order by x.share_bp desc, c.display_name limit 1`);
      if (!o) throw new OrgError('This home has no owner on file. Add the owner to the home first.', 'invalid');
      people.push({ role: 'owner', party_id: o.party, user_id: null, name: o.name, email: o.email, sort: 0 });
      label = `Owner papers for ${o.address}`;
    } else {
      const [o] = await rows<{ party: string | null; name: string; email: string | null; address: string | null; stage: string }>(tx, sql`select owner_party_id as party, name, email, property_address as address, stage from property.owner_leads where id = ${subject.id}`);
      if (!o) throw new OrgError('Owner not found.', 'not_found');
      if (o.stage === 'lost') throw new OrgError('Reopen the lead first.', 'invalid');
      const missingUse = o.stage === 'signed' ? null : await leadUseMissingTx(tx, subject.id);
      if (missingUse) throw new OrgError(missingUse, 'invalid');
      people.push({ role: 'owner', party_id: o.party, user_id: null, name: o.name, email: o.email, sort: 0 });
      label = `Management forms for ${o.address ?? o.name}`;
    }
    if (d.agentSigns) {
      const [u] = await rows<{ name: string; email: string }>(tx, sql`select name, email::text as email from public.users where id = ${by}`);
      people.push({ role: 'agent', party_id: null, user_id: by, name: u?.name || 'Agent', email: u?.email ?? null, sort: 2 });
    }
    const missing = people.find((p) => !p.email);
    if (missing) throw new OrgError(d.channel === 'whatsapp'
      ? `${missing.name} has no email address. Add one first: the signing code and the signed copies go by email.`
      : `${missing.name} has no email address. Add one first: the signing link goes by email.`, 'invalid');

    // Already out for signing: sending it again would mean two copies to sign (QA QM-F-13).
    const busy = await rows<{ number: string; title: string }>(tx, sql`select k.number, d.title from property.signing_packets k
      join property.packet_documents d on d.packet_id = k.id and d.tenant_id = k.tenant_id
      where k.subject_type = ${subject.type} and k.subject_id = ${subject.id} and k.status = 'sent' and k.expires_at > now()
        and (d.template_id = any(${`{${d.templateIds.join(',')}}`}::uuid[]) or d.family_id in (select family_id from property.form_templates where id = any(${`{${d.templateIds.join(',')}}`}::uuid[]))
          or d.source_document_id = any(${`{${d.documentIds.join(',')}}`}::uuid[])) limit 1`);
    if (busy[0]) throw new OrgError(`${busy[0].title} is already out for signing (${busy[0].number}). Cancel that packet first to send it again.`, 'conflict');

    // The documents, each frozen now: what is read is what is signed.
    const docs: { title: string; template_id: string | null; family_id: string | null; source_document_id: string | null; file_id: string; sha: string; filled: Record<string, string>; mapping: FormMapping }[] = [];
    for (const id of d.templateIds) {
      const [t] = await rows<{ id: string; family_id: string; name: string; file_id: string; file_sha256: string; mapping: FormMapping; signer_roles: SignerRole[]; reviewed: boolean; catalog_key: string | null; source: string }>(tx, sql`
        select id, family_id, name, file_id, file_sha256, mapping, signer_roles, reviewed_at is not null as reviewed, catalog_key, source from property.form_templates where id = ${id} and active`);
      if (!t) throw new OrgError('One of the forms was replaced or retired. Reload the page and choose again.', 'conflict');
      if (t.source === 'association' && !(await associationAccessTx(tx))) throw new OrgError(`${t.name} is a Texas REALTORS form, for members only, and they are switched off for your brokerage. Ask Rent Hatch support.`, 'forbidden');
      if (t.signer_roles.includes('agent') && !d.agentSigns) throw new OrgError(`${t.name} needs your agent's signature too. Leave "I sign for the brokerage after them" ticked.`, 'invalid');
      const missingRole = t.signer_roles.find((r) => r !== 'agent' && !people.some((p) => p.role === r));
      if (missingRole) throw new OrgError(`${t.name} is signed by the ${SIGNER_ROLE_LABELS[missingRole].toLowerCase()}, who does not sign ${subject.type === 'lease' ? 'lease papers' : subject.type === 'application' ? 'an application' : 'an owner\'s papers'}. Send it from the right page, or change who signs it under Forms.`, 'invalid');
      // Matches guessed from field names are only suggestions (QA QM-F-06).
      if (!t.reviewed) throw new OrgError(`Check what each field of ${t.name} fills with first: open it under Forms, look at the sample copy, and save.`, 'invalid');
      // TREC's flood notice is the landlord's answers: its tick boxes must be matched to them (QA DR-F-01).
      const floodBoxes = ['flood.in100yr', 'flood.in500yr', 'flood.flooded5yrs'].flatMap((q) => [`${q}:yes`, `${q}:no`]);
      if (t.catalog_key === 'trec_flood' && !floodBoxes.every((k) => Object.values(t.mapping).includes(k))) {
        throw new OrgError(`Match all six tick boxes of ${t.name} (Yes and No for each of the three flood answers) first, under Forms: otherwise an answer could go out with nothing ticked.`, 'invalid');
      }
      // The flood notice is the landlord's answer: never sent with the questions unanswered (QA QM-F-03).
      if (Object.values(t.mapping).some((k) => k.startsWith('flood.')) && !flood) {
        throw new OrgError(propertyId ? `${t.name} needs the landlord's flood answers for this home. Answer them under Properties first.` : `${t.name} needs the landlord's flood answers, and this owner's home is not set up yet. Send it once the home is on the books.`, 'invalid');
      }
      const f = await getFile(db, tenantId, t.file_id);
      const bytes = f ? await readFileBytes(f) : null;
      if (!bytes || sha(bytes) !== t.file_sha256) throw new OrgError(`The file of ${t.name} is missing or changed. Upload the form again.`, 'invalid');
      const filled = Object.fromEntries(Object.values(t.mapping).filter((k) => !k.startsWith('sign.')).map((k) => [k, values[k] ?? '']));
      const out = await fillPdf(bytes, t.mapping, filled, { flatten: true, title: t.name });
      // The signers' names must fit the signature boxes drawn on the form: caught now, by the office, and not by a
      // signer who cannot fix it (QA AM-01). fillPdf says which box and to make it wider.
      const signBoxes = Object.fromEntries(Object.entries(t.mapping).filter(([fld, k]) => parseBox(fld) && k.startsWith('sign.')));
      if (Object.keys(signBoxes).length) {
        const day = new Date().toISOString().slice(0, 10);
        await fillPdf(bytes, signBoxes, signatureValues(people.map((x) => ({ role: x.role, typed: x.name, day }))), { flatten: false, title: t.name });
      }
      const fileId = await storeFile(tx, tenantId, by, { filename: `${t.name}.pdf`, mime: 'application/pdf', bytes: out }, 'property_document', false);
      // The matching is frozen with the copy: the signed copy is made the same way, whatever changes on the form later (QA QM-F-05).
      docs.push({ title: t.name, template_id: t.id, family_id: t.family_id, source_document_id: null, file_id: fileId, sha: sha(out), filled, mapping: t.mapping });
    }
    for (const id of d.documentIds) {
      const [doc] = await rows<{ file_id: string; title: string; mime: string }>(tx, sql`select d.file_id, d.title, f.mime from property.documents d join public.files f on f.id = d.file_id and f.tenant_id = d.tenant_id
        where d.id = ${id} and d.subject_type = ${subject.type} and d.subject_id = ${subject.id} and d.removed_at is null`);
      if (!doc) throw new OrgError('Upload the document here first, then choose it.', 'invalid');
      if (doc.mime !== 'application/pdf') throw new OrgError(`${doc.title} is not a PDF. Save it as a PDF to send it to sign.`, 'invalid');
      const f = await getFile(db, tenantId, doc.file_id);
      const bytes = f ? await readFileBytes(f) : null;
      if (!bytes) throw new OrgError(`The file of ${doc.title} is missing.`, 'invalid');
      // Read now, as it will be when the signed copy is made: a broken or locked PDF is refused here, not at the last signature.
      const unreadable = `${doc.title} could not be read as a PDF. Save it again as a PDF and upload that.`;
      let pages = 0;
      try { pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount(); } catch (e) {
        throw new OrgError(String(e).includes('encrypted') ? `${doc.title} is a locked (encrypted) PDF. Save an unlocked copy and upload that.` : unreadable, 'invalid');
      }
      if (!pages) throw new OrgError(unreadable, 'invalid');
      docs.push({ title: doc.title, template_id: null, family_id: null, source_document_id: id, file_id: doc.file_id, sha: sha(bytes), filled: {}, mapping: {} });
    }

    const days = await settingTx(tx, P.signLinkDays);
    const [num] = await rows<{ n: string }>(tx, sql`select app_next_number('signing_packet', 'SIGN-', 5) as n`);
    const title = d.title || label;
    const [packet] = await rows<{ id: string }>(tx, sql`insert into property.signing_packets (tenant_id, number, subject_type, subject_id, property_id, title, expires_at, created_by)
      values (${tenantId}, ${num!.n}, ${subject.type}, ${subject.id}, ${propertyId}, ${title}, now() + make_interval(days => ${days}), ${by}) returning id`);
    const packetId = packet!.id;
    for (const [i, x] of docs.entries()) {
      await tx.execute(sql`insert into property.packet_documents (tenant_id, packet_id, sort, template_id, family_id, source_document_id, title, file_id, sha256, filled, mapping)
        values (${tenantId}, ${packetId}, ${i}, ${x.template_id}, ${x.family_id}, ${x.source_document_id}, ${x.title}, ${x.file_id}, ${x.sha}, ${JSON.stringify(x.filled)}::jsonb, ${JSON.stringify(x.mapping)}::jsonb)`);
    }
    for (const p of people) {
      await tx.execute(sql`insert into property.packet_signers (tenant_id, packet_id, sort, role, party_id, user_id, name, email)
        values (${tenantId}, ${packetId}, ${p.sort}, ${p.role}, ${p.party_id}, ${p.user_id}, ${p.name}, ${p.email})`);
    }
    await event(tx, tenantId, packetId, null, 'created', { detail: { by, documents: docs.map((x) => ({ title: x.title, sha256: x.sha })) } });
    await openNextTx(tx, tenantId, packetId, d.channel);
    await audit(tx, tenantId, actor, { type: subject.type, id: subject.id }, 'signing.sent', { packet: num!.n, documents: docs.length, channel: d.channel, ...(changed.length ? { changed } : {}) });
    return packetId;
  });
}

/**
 * Give a link to everyone whose turn it is (the lowest order not signed yet). Returns how many were sent.
 * On WhatsApp the link is not emailed: the team shares it from their own phone (the packet shows the button). The
 * agent, and everyone whose turn comes later, still gets it by email.
 */
async function openNextTx(tx: Tx, tenantId: string, packetId: string, channel: SendChannel = 'email') {
  const all = await rows<Signer & { title: string; docs: string; days: number }>(tx, sql`select s.id, s.sort, s.role, s.party_id, s.user_id, s.name, s.email, s.status, s.token_sealed as sealed, s.signed_at::text,
      p.title, (select string_agg(d.title, '; ' order by d.sort) from property.packet_documents d where d.packet_id = p.id and d.tenant_id = p.tenant_id) as docs,
      greatest(1, ceil(extract(epoch from p.expires_at - now()) / 86400))::int as days
    from property.packet_signers s join property.signing_packets p on p.id = s.packet_id and p.tenant_id = s.tenant_id where s.packet_id = ${packetId} order by s.sort, s.name`);
  const open = all.filter((s) => s.status !== 'signed');
  if (!open.length) return 0;
  const turn = Math.min(...open.map((s) => s.sort));
  const notices = await noticesTextTx(tx);
  let n = 0;
  for (const s of open.filter((x) => x.sort === turn && x.status === 'waiting')) {
    const token = randomBytes(24).toString('base64url');
    await tx.execute(sql`update property.packet_signers set status = 'sent', token_hash = ${sha(token)}, token_sealed = ${encryptSecret(token, undefined, seal(tenantId, s.id))} where id = ${s.id}`);
    if (channel === 'whatsapp' && s.role !== 'agent') {
      await event(tx, tenantId, packetId, s.id, 'sent', { detail: { via: 'whatsapp' } });
      n++;
      continue;
    }
    await enqueueMessage(tx, tenantId, {
      key: `prop:sign-packet:${s.id}`, type: 'prop_sign_packet', channel: 'email', toAddress: s.email, toName: s.name,
      meta: { ...(s.party_id ? { partyId: s.party_id } : {}), fields: { 'customer.name': s.name, 'customer.first_name': firstName(s.name), 'packet.title': s.title, 'packet.documents': s.docs, sign_link: linkOf(token), 'sign.days': String(s.days), 'notices.text': notices } },
    });
    await event(tx, tenantId, packetId, s.id, 'sent', { detail: { to: s.email } });
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- the signer's side

async function byToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [r] = await db.execute<{ tenant_id: string; signer_id: string }>(sql`select * from property.packet_signer_for_token(${sha(token)})`);
  return r ?? null;
}

type SignerRow = {
  id: string; packet_id: string; role: SignerRole; name: string; email: string; status: string; verified_at: string | null; verified_browser: string | null; code_expires: string | null; code_tries: number;
  signed_at: string | null; signature_text: string | null; packet_status: string; number: string; title: string; subject_type: string; subject_id: string; business: string; phone: string | null;
};
const signerTx = async (tx: Tx, id: string, lock = false) => (await rows<SignerRow>(tx, sql`
  select s.id, s.packet_id, s.role, s.name, s.email, s.status, s.verified_at::text, s.verified_browser, s.code_expires::text, s.code_tries, to_char(s.signed_at, 'YYYY-MM-DD HH24:MI TZ') as signed_at, s.signature_text,
    p.status as packet_status, p.number, p.title, p.subject_type, p.subject_id, t.name as business, t.phone
  from property.packet_signers s join property.signing_packets p on p.id = s.packet_id and p.tenant_id = s.tenant_id join public.tenants t on t.id = s.tenant_id
  where s.id = ${id} ${lock ? sql`for update of s, p` : sql``}`))[0];

/** The code was confirmed in this browser: the one holding the secret it was given then (QA DR-10). */
const verifiedHere = (s: { verified_at: string | null; verified_browser: string | null }, browser: string | null | undefined) =>
  !!s.verified_at && !!s.verified_browser && !!browser && sha(browser) === s.verified_browser;

/** What a signer sees on their link; `browser` is the secret this browser got when it confirmed the code. */
export async function signerView(db: Db, token: string, browser?: string | null) {
  const ref = await byToken(db, token);
  if (!ref) return null;
  return run(db, ref.tenant_id, async (tx) => {
    const row = await signerTx(tx, ref.signer_id);
    if (!row) return null;
    const { verified_browser: _secret, ...s } = row;
    const documents = await rows<{ id: string; title: string; signed: boolean }>(tx, sql`select id, title, signed_file_id is not null as signed from property.packet_documents where packet_id = ${s.packet_id} order by sort`);
    const others = await rows<{ name: string; role: SignerRole; status: string }>(tx, sql`select name, role, status from property.packet_signers where packet_id = ${s.packet_id} and id <> ${s.id} order by sort, name`);
    const notices = await noticesTextTx(tx);
    // A tenant signing lease papers also ticks each lease disclosure (Settings, Leasing).
    const disclosures = s.subject_type === 'lease' && s.role === 'tenant' ? (await leaseDisclosuresTx(tx, ref.tenant_id)).map((x) => ({ id: x.id, title: x.title, body: x.body, version: x.version })) : [];
    return {
      ...s, documents, disclosures, others: others.map((o) => ({ ...o, roleLabel: SIGNER_ROLE_LABELS[o.role] })), codeRequired: await settingTx(tx, P.signCodeRequired),
      verified: verifiedHere(row, browser), consent: ESIGN_CONSENT, notices: notices ? notices.split('\n').map((l) => { const i = l.indexOf(': '); return { label: l.slice(0, i), url: l.slice(i + 2) }; }) : [],
    };
  });
}

/** Noted once, from the signer's browser. */
export async function markPacketViewed(db: Db, token: string, ip: string | null, agent: string | null) {
  const ref = await byToken(db, token);
  if (!ref) return;
  await run(db, ref.tenant_id, async (tx) => {
    const [s] = await rows<{ packet_id: string }>(tx, sql`update property.packet_signers set first_viewed_at = now() where id = ${ref.signer_id} and first_viewed_at is null and status = 'sent' returning packet_id`);
    if (s) await event(tx, ref.tenant_id, s.packet_id, ref.signer_id, 'viewed', { ip, agent });
  });
}

/** A document of the packet: the copy to read, or the signed copy once everyone signed. */
export async function packetDocumentFile(db: Db, token: string, documentId: string) {
  const ref = await byToken(db, token);
  if (!ref || !z.uuid().safeParse(documentId).success) return null;
  const doc = await run(db, ref.tenant_id, async (tx) => (await rows<{ file_id: string; signed_file_id: string | null; title: string }>(tx, sql`
    select d.file_id, d.signed_file_id, d.title from property.packet_documents d join property.packet_signers s on s.packet_id = d.packet_id and s.tenant_id = d.tenant_id
    where s.id = ${ref.signer_id} and d.id = ${documentId}`))[0]);
  if (!doc) return null;
  const f = await getFile(db, ref.tenant_id, doc.signed_file_id ?? doc.file_id);
  const bytes = f ? await readFileBytes(f) : null;
  return f && bytes ? { filename: `${doc.title}${doc.signed_file_id ? ' (signed)' : ''}.pdf`, mime: 'application/pdf', bytes } : null;
}

/** Email the signer a one-time code. At most one a minute. */
export async function sendSigningCode(db: Db, token: string, ip: string | null, agent: string | null) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This signing link is not valid any more. Ask for a new one.', 'not_found');
  return run(db, ref.tenant_id, async (tx) => {
    const s = await signerTx(tx, ref.signer_id, true);
    if (!s || s.status !== 'sent' || s.packet_status !== 'sent') throw new OrgError('There is nothing to sign on this link.', 'invalid');
    if (await restingTx(tx, s.id)) throw new OrgError(RESTING, 'invalid');
    const [recent] = await rows(tx, sql`select 1 from property.packet_signers where id = ${s.id} and code_expires > now() + make_interval(mins => ${CODE_MINUTES - 1})`);
    if (recent) throw new OrgError('A code was just sent. Check your email (and the spam folder), or ask again in a minute.', 'conflict');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await tx.execute(sql`update property.packet_signers set code_hash = ${sha(`${s.id}:${code}`)}, code_expires = now() + make_interval(mins => ${CODE_MINUTES}), code_tries = 0 where id = ${s.id}`);
    await enqueueMessage(tx, ref.tenant_id, {
      key: `prop:sign-code:${s.id}:${Date.now()}`, type: 'prop_sign_code', channel: 'email', toAddress: s.email, toName: s.name,
      meta: { fields: { 'customer.name': s.name, 'customer.first_name': firstName(s.name), 'packet.title': s.title, 'sign.code': code } },
    });
    await event(tx, ref.tenant_id, s.packet_id, s.id, 'code_sent', { ip, agent, detail: { to: s.email } });
    return { email: s.email.replace(/^(.).*(@.*)$/, '$1…$2') };
  });
}

const RESTING = 'Too many wrong codes. For your safety this link rests for an hour; then ask for a new code. Not you? Tell the office that sent it.';
/** Ten wrong codes within the hour, whatever code they were for. */
const restingTx = async (tx: Tx, signerId: string) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from property.packet_events
  where signer_id = ${signerId} and event = 'code_failed' and at > now() - interval '1 hour'`))[0]!.n >= HOUR_TRIES;

/**
 * Check the code. Five wrong tries and a new code is needed; ten in an hour and the link rests for an hour.
 * Returns a secret for this browser to keep: the confirmation holds only where it is presented.
 */
export async function verifySigningCode(db: Db, token: string, code: string, ip: string | null, agent: string | null): Promise<{ browser: string }> {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This signing link is not valid any more. Ask for a new one.', 'not_found');
  const c = z.string().trim().regex(/^\d{6}$/, 'Type the 6-digit code from the email.').parse(code);
  const browser = randomBytes(24).toString('base64url');
  const outcome = await run(db, ref.tenant_id, async (tx) => {
    const [s] = await rows<{ packet_id: string; code_hash: string | null; live: boolean; code_tries: number; status: string }>(tx, sql`
      select packet_id, code_hash, coalesce(code_expires > now(), false) as live, code_tries, status from property.packet_signers where id = ${ref.signer_id} for update`);
    if (!s || s.status !== 'sent') throw new OrgError('There is nothing to sign on this link.', 'invalid');
    if (await restingTx(tx, ref.signer_id)) return 'resting' as const;
    if (!s.code_hash || !s.live || s.code_tries >= CODE_TRIES) return 'expired' as const;
    if (sha(`${ref.signer_id}:${c}`) !== s.code_hash) {
      await tx.execute(sql`update property.packet_signers set code_tries = code_tries + 1 where id = ${ref.signer_id}`);
      await event(tx, ref.tenant_id, s.packet_id, ref.signer_id, 'code_failed', { ip, agent });
      return 'wrong' as const;
    }
    await tx.execute(sql`update property.packet_signers set verified_at = now(), verified_browser = ${sha(browser)}, code_hash = null where id = ${ref.signer_id}`);
    await event(tx, ref.tenant_id, s.packet_id, ref.signer_id, 'code_verified', { ip, agent });
    return 'ok' as const;
  });
  // Recorded either way; the refusal comes after, so a wrong try is counted.
  if (outcome === 'resting') throw new OrgError(RESTING, 'invalid');
  if (outcome === 'expired') throw new OrgError('That code has expired or was tried too many times. Ask for a new code.', 'invalid');
  if (outcome === 'wrong') throw new OrgError('That code is not right. Check the latest email and try again.', 'invalid');
  return { browser };
}

/** Words of a name, ignoring case, accents, punctuation and anything in brackets. */
const FOLD: Record<string, string> = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i' };
const words = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[łøđðþßæœı]/g, (c) => FOLD[c]!).replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).filter(Boolean);

const signSchema = z.object({
  name: z.string().trim().min(3, 'Type your full name to sign.').max(120).transform((x) => x.normalize('NFC')),
  title: z.string().trim().max(120).transform((x) => x.normalize('NFC')).nullish(),
  consent: z.literal(true, { error: 'Tick the box to agree to sign electronically.' }),
  agree: z.literal(true, { error: 'Tick the box to sign.' }),
  /** "id:version" of each lease disclosure ticked (tenants signing lease papers). */
  acknowledged: z.array(z.string().max(80)).max(50).default([]),
});

/** The signer signs everything in the packet. The last signature makes the signed copies. */
export async function signPacket(db: Db, token: string, input: z.input<typeof signSchema> & { ip: string | null; agent: string | null; browser?: string | null }) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This signing link is not valid any more. Ask for a new one.', 'not_found');
  const d = signSchema.parse(input);
  const tenantId = ref.tenant_id;
  const result = await run(db, tenantId, async (tx): Promise<{ completed: boolean } | { tooLong: string; name: string; path: string; key: string }> => {
    const s = await signerTx(tx, ref.signer_id, true);
    if (!s) throw new OrgError('Not found.', 'not_found');
    if (s.status === 'signed') throw new OrgError('You already signed.', 'conflict');
    if (s.status !== 'sent' || s.packet_status !== 'sent') throw new OrgError('This packet is closed: there is nothing to sign.', 'invalid');
    if ((await settingTx(tx, P.signCodeRequired)) && !verifiedHere(s, input.browser)) {
      throw new OrgError(s.verified_at ? 'Confirm the code from your email in this browser first: the code was confirmed in another one.' : 'Confirm the code from your email first.', 'invalid');
    }
    const title = d.title || null;
    // The typed name goes on the forms themselves, so it must be printable there (QA QM-F-02).
    const bad = (await unprintable(d.name)) ?? (title ? await unprintable(title) : null);
    if (bad) throw new OrgError(`“${bad}” cannot be printed on these forms yet. Type your name with plain letters (for example L for Ł); your email check and this record still show it is you.`, 'invalid');
    if (!title && !words(s.name).every((w) => new Set(words(d.name)).has(w))) {
      throw new OrgError(`Type your full name as it is on the documents (${s.name}). Signing for a company or trust? Fill in your title too.`, 'invalid');
    }
    // What they read is what they sign: every copy still matches its fingerprint.
    for (const doc of await rows<{ file_id: string; sha256: string; title: string }>(tx, sql`select file_id, sha256, title from property.packet_documents where packet_id = ${s.packet_id}`)) {
      const f = await getFile(db, tenantId, doc.file_id);
      const bytes = f ? await readFileBytes(f) : null;
      if (!bytes || sha(bytes) !== doc.sha256) throw new OrgError(`${doc.title} changed after it was sent. Ask for a new link.`, 'conflict');
    }
    const tooLong = await signaturesFitTx(db, tx, tenantId, s.packet_id, s.id, d.name);
    if (tooLong) return { tooLong, name: s.name, path: subjectPath(s.subject_type, s.subject_id), key: `packet-too-long:${s.packet_id}:${s.id}` };
    const disclosures = s.subject_type === 'lease' && s.role === 'tenant' ? acknowledge(await leaseDisclosuresTx(tx, tenantId), d.acknowledged) : [];
    await event(tx, tenantId, s.packet_id, s.id, 'consented', { ip: input.ip, agent: input.agent, detail: { sha256: sha(ESIGN_CONSENT) } });
    await tx.execute(sql`update property.packet_signers set status = 'signed', consent_text = ${ESIGN_CONSENT}, consent_at = now(), signature_text = ${d.name}, signer_title = ${title},
      signed_at = now(), signed_ip = ${input.ip}, signed_agent = ${input.agent?.slice(0, 400) ?? null}, first_viewed_at = coalesce(first_viewed_at, now()) where id = ${s.id}`);
    await event(tx, tenantId, s.packet_id, s.id, 'signed', { ip: input.ip, agent: input.agent, detail: { typed: d.name, title, disclosures } });
    const [left] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from property.packet_signers where packet_id = ${s.packet_id} and status <> 'signed'`);
    if (left!.n === 0) {
      await completeTx(db, tx, tenantId, s.packet_id);
      return { completed: true };
    }
    await openNextTx(tx, tenantId, s.packet_id);
    return { completed: false };
  });
  if ('tooLong' in result) {
    // The signer cannot fix this (their name must be in full): the office is told, apart from the refused signature.
    await run(db, tenantId, (tx) => notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: result.key, path: result.path,
      what: `${result.name} could not sign: their name is too long for the signature box on ${result.tooLong}. Make the box wider under Forms, cancel the packet and send it again.` }));
    throw new OrgError(`Your name is too long for the signature line on ${result.tooLong}. The office has been told: they will make the line wider and send you a new link. Nothing was signed.`, 'invalid');
  }
  return result;
}

/** The signer says no. The packet stops and the team is told. */
export async function declinePacket(db: Db, token: string, reason: string, ip: string | null, agent: string | null) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This signing link is not valid any more.', 'not_found');
  const why = z.string().trim().min(3, 'Tell us why in a few words.').max(450, 'Keep it under 450 characters.').parse(reason);
  return run(db, ref.tenant_id, async (tx) => {
    const s = await signerTx(tx, ref.signer_id, true);
    if (!s || s.status !== 'sent' || s.packet_status !== 'sent') throw new OrgError('This packet is closed.', 'conflict');
    await tx.execute(sql`update property.packet_signers set status = 'declined', declined_at = now(), decline_reason = ${why} where id = ${s.id}`);
    await tx.execute(sql`update property.packet_signers set status = 'void' where packet_id = ${s.packet_id} and status in ('waiting','sent')`);
    await tx.execute(sql`update property.signing_packets set status = 'declined' where id = ${s.packet_id}`);
    await event(tx, ref.tenant_id, s.packet_id, s.id, 'declined', { ip, agent, detail: { reason: why } });
    await notifyApproversTx(tx, ref.tenant_id, { type: 'prop_deadline', key: `packet-declined:${s.packet_id}`, path: subjectPath(s.subject_type, s.subject_id),
      what: `${s.name} did not sign ${s.title}: ${why}` });
  });
}

// ---------------------------------------------------------------- signed copies

type EventRow = { at: string; event: string; who: string | null; ip: string | null };
const EVENT_TEXT: Record<string, string> = {
  created: 'Prepared', sent: 'Link emailed', viewed: 'Opened', code_sent: 'Code emailed', code_failed: 'Wrong code typed', code_verified: 'Email confirmed with code',
  consented: 'Agreed to sign electronically', signed: 'Signed', declined: 'Declined', completed: 'Completed', voided: 'Cancelled', reminded: 'Reminder emailed',
};

/** The signature page: the documents, the signers, and every step with time and IP. */
async function certificateTx(tx: Tx, packetId: string): Promise<Buffer> {
  const [p] = await rows<{ number: string; title: string; business: string; created: string; by: string | null }>(tx, sql`select p.number, p.title, t.name as business,
    to_char(p.created_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as created, u.name as by from property.signing_packets p join public.tenants t on t.id = p.tenant_id
    left join public.users u on u.id = p.created_by where p.id = ${packetId}`);
  const docs = await rows<{ title: string; sha256: string; code: string | null; effective: string | null; library: boolean }>(tx, sql`select d.title, d.sha256, t.form_code as code, t.effective_on::text as effective, t.id is not null as library
    from property.packet_documents d left join property.form_templates t on t.id = d.template_id and t.tenant_id = d.tenant_id where d.packet_id = ${packetId} order by d.sort`);
  const signers = await rows<{ name: string; role: SignerRole; email: string; typed: string; title: string | null; at: string; ip: string | null; verified: boolean }>(tx, sql`
    select name, role, email, signature_text as typed, signer_title as title, to_char(signed_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as at, signed_ip as ip, verified_at is not null as verified
    from property.packet_signers where packet_id = ${packetId} order by sort, signed_at`);
  const acks = (await rows<{ who: string; list: { title: string; version: number }[] }>(tx, sql`select s.name as who, e.detail->'disclosures' as list from property.packet_events e
    join property.packet_signers s on s.id = e.signer_id and s.tenant_id = e.tenant_id where e.packet_id = ${packetId} and e.event = 'signed' and jsonb_array_length(coalesce(e.detail->'disclosures', '[]'::jsonb)) > 0`))
    .flatMap((a) => a.list.map((x) => [a.who, x.title, String(x.version)]));
  const events = await rows<EventRow>(tx, sql`select to_char(e.at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as at, e.event, s.name as who, e.ip
    from property.packet_events e left join property.packet_signers s on s.id = e.signer_id and s.tenant_id = e.tenant_id where e.packet_id = ${packetId} order by e.at, e.id`);
  return renderPdf({
    title: 'Signature certificate',
    subtitle: [`${p!.business} · ${p!.number} · ${p!.title}`, 'Signed electronically with Rent Hatch. Each signer agreed to sign electronically and typed their name;', 'where shown, they also confirmed their email with a one-time code.'],
    footer: `Signature certificate ${p!.number}`,
    blocks: [
      { kind: 'pairs', pairs: [['Packet', p!.number], ['Prepared by', p!.by ?? p!.business], ['Prepared at (UTC)', p!.created]] },
      { kind: 'heading', text: 'Documents' },
      { kind: 'table', columns: [{ label: 'Document', width: 4 }, { label: 'Form', width: 2 }, { label: 'Fingerprint of the copy sent (SHA-256)', width: 4 }],
        rows: docs.map((x) => [x.title, x.code ? `${x.code}${x.effective ? ` (${x.effective})` : ''}` : x.library ? 'Form library' : 'Uploaded', `${x.sha256.slice(0, 40)}…`]) },
      { kind: 'heading', text: 'Signers' },
      { kind: 'table', columns: [{ label: 'Name', width: 3 }, { label: 'As', width: 2 }, { label: 'Email', width: 3 }, { label: 'Signed (UTC)', width: 3 }, { label: 'IP', width: 2 }, { label: 'Code', width: 1 }],
        rows: signers.map((x) => [x.typed + (x.title ? `, ${x.title}` : ''), SIGNER_ROLE_LABELS[x.role], x.email, x.at, x.ip ?? '-', x.verified ? 'Yes' : 'No']) },
      ...(acks.length ? [{ kind: 'heading' as const, text: 'Disclosures acknowledged' }, { kind: 'table' as const, columns: [{ label: 'By', width: 3 }, { label: 'Disclosure', width: 6 }, { label: 'Version', width: 1, align: 'right' as const }], rows: acks }] : []),
      { kind: 'heading', text: 'History' },
      { kind: 'table', columns: [{ label: 'When (UTC)', width: 3 }, { label: 'What', width: 4 }, { label: 'Who', width: 3 }, { label: 'IP', width: 2 }],
        rows: events.map((e) => [e.at, EVENT_TEXT[e.event] ?? e.event, e.who ?? '-', e.ip ?? '-']) },
      { kind: 'heading', text: 'Consent to sign electronically' },
      { kind: 'text', size: 9, lines: [ESIGN_CONSENT] },
      { kind: 'text', size: 9, lines: [`Check that a copy is genuine and unchanged at ${appUrl()}/sign/verify: upload the PDF and it is compared with the fingerprint kept when it was signed.`] },
    ],
  });
}

/** What the signers' typed names put on the forms: names, the day, initials. */
function signatureValues(signers: { role: SignerRole; typed: string; day: string }[]) {
  const out: Record<string, string> = {};
  for (const s of signers) {
    out[`sign.${s.role}.name`] = [out[`sign.${s.role}.name`], s.typed].filter(Boolean).join(', ');
    out[`sign.${s.role}.date`] = `${s.day.slice(5, 7)}/${s.day.slice(8, 10)}/${s.day.slice(0, 4)}`;
    out[`sign.${s.role}.initials`] = [out[`sign.${s.role}.initials`], initialsOf(s.typed)].filter(Boolean).join(' ');
  }
  return out;
}

/**
 * Before a signature is taken (QA QM-TXR-09): the names typed so far fit the signature boxes drawn on the forms, so
 * a long name is caught while that signer is here, not when the last one signs.
 */
async function signaturesFitTx(db: Db, tx: Tx, tenantId: string, packetId: string, signerId: string, typed: string): Promise<string | null> {
  const docs = await rows<{ title: string; mapping: FormMapping; filled: Record<string, string>; t_file: string | null }>(tx, sql`
    select d.title, d.mapping, d.filled, t.file_id as t_file from property.packet_documents d join property.form_templates t on t.id = d.template_id and t.tenant_id = d.tenant_id
    where d.packet_id = ${packetId}`);
  const boxed = docs.filter((d) => Object.entries(d.mapping).some(([f, k]) => parseBox(f) && k.startsWith('sign.')));
  if (!boxed.length) return null;
  const signed = await rows<{ role: SignerRole; typed: string; day: string }>(tx, sql`
    select role, case when id = ${signerId} then ${typed} else signature_text end as typed, coalesce(signed_at, now())::date::text as day
    from property.packet_signers where packet_id = ${packetId} and (status = 'signed' or id = ${signerId}) order by sort`);
  const signatures = signatureValues(signed);
  for (const d of boxed) {
    const f = d.t_file ? await getFile(db, tenantId, d.t_file) : null;
    const bytes = f ? await readFileBytes(f) : null;
    if (!bytes) continue;
    const only = Object.fromEntries(Object.entries(d.mapping).filter(([fld, k]) => parseBox(fld) && k.startsWith('sign.')));
    try {
      await fillPdf(bytes, only, { ...d.filled, ...signatures }, { flatten: false, title: d.title });
    } catch (e) {
      if (e instanceof OrgError && /does not fit/.test(e.message)) return d.title;
      throw e;
    }
  }
  return null;
}

/** Everyone signed: make each signed copy, file it with the lease or owner, email the copies, and do what signing sets off. */
async function completeTx(db: Db, tx: Tx, tenantId: string, packetId: string) {
  const [p] = await rows<{ number: string; title: string; subject_type: FormSubject['type']; subject_id: string; property_id: string | null; created_by: string }>(tx, sql`
    select number, title, subject_type, subject_id, property_id, created_by from property.signing_packets where id = ${packetId} for update`);
  const signers = await rows<{ role: SignerRole; name: string; email: string; party_id: string | null; typed: string; day: string }>(tx, sql`
    select role, name, email, party_id, signature_text as typed, signed_at::date::text as day from property.packet_signers where packet_id = ${packetId} order by sort`);
  await tx.execute(sql`update property.signing_packets set status = 'completed', completed_at = now() where id = ${packetId}`);
  await event(tx, tenantId, packetId, null, 'completed');
  const signatures = signatureValues(signers);
  const docs = await rows<{ id: string; title: string; template_id: string | null; family_id: string | null; file_id: string; filled: Record<string, string>; t_file: string | null; mapping: FormMapping; kind: FormKind | null; catalog_key: string | null }>(tx, sql`
    select d.id, d.title, d.template_id, d.family_id, d.file_id, d.filled, t.file_id as t_file, d.mapping, t.kind, t.catalog_key
    from property.packet_documents d left join property.form_templates t on t.id = d.template_id and t.tenant_id = d.tenant_id where d.packet_id = ${packetId} order by d.sort`);

  // What signing sets off for an owner, first, so their papers can go straight onto the home it puts on the books:
  // the IABS counts as given, and a signed management agreement signs the owner up.
  if (p!.subject_type === 'owner_lead') {
    const actor: Actor = { type: 'customer', userId: `lead:${p!.subject_id}` };
    if (docs.some((x) => x.catalog_key === 'trec_iabs')) {
      const [l] = await rows<{ given: boolean }>(tx, sql`select iabs_given_at is not null as given from property.owner_leads where id = ${p!.subject_id}`);
      // Recorded for the team member who sent it: they gave the notice.
      if (!l?.given) await recordLeadIabsTx(tx, tenantId, { type: 'user', userId: p!.created_by }, p!.subject_id, 'email');
    }
    // The management agreement signed now or in an earlier packet: the owner is signed up once every form
    // required for signing up an owner is done too (QA QM-F-01); until then the team is told what is missing.
    const [agreed] = await rows(tx, sql`select 1 from property.packet_documents d join property.signing_packets k on k.id = d.packet_id and k.tenant_id = d.tenant_id
      join property.form_templates t on t.id = d.template_id and t.tenant_id = d.tenant_id where k.subject_type = 'owner_lead' and k.subject_id = ${p!.subject_id} and k.status = 'completed' and t.kind = 'owner_agreement'
      union all select 1 from property.owner_agreements a where a.lead_id = ${p!.subject_id} and a.status = 'signed'`);
    const [l] = await rows<{ stage: string; name: string }>(tx, sql`select stage, name from property.owner_leads where id = ${p!.subject_id}`);
    if (agreed && l && l.stage !== 'signed' && l.stage !== 'lost') {
      const block = await formsBlockTx(tx, { type: 'owner_lead', id: p!.subject_id });
      if (!block) {
        await moveOwnerLeadTx(tx, tenantId, actor, p!.subject_id, { stage: 'signed' }, { formsChecked: true });
        await nextStepsTx(tx, tenantId, actor, p!.subject_id);
      } else {
        await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `packet-owner-waiting:${packetId}`, path: `/owner-leads/${p!.subject_id}`,
          what: `${l.name} signed the management agreement but is not signed up yet. ${block}` });
      }
    }
  }

  // A lease's papers go with the lease (the tenant sees them); an owner's with their home once it is on the books (the owner sees them).
  // An application's stay with the application (the office's file); a home owner's go on the home, where the owner sees them.
  let target: { type: 'lease' | 'owner_lead' | 'property' | 'application'; id: string; propertyId: string | null; owner: boolean; tenant: boolean } = p!.subject_type === 'lease'
    ? { type: 'lease', id: p!.subject_id, propertyId: p!.property_id, owner: false, tenant: true }
    : p!.subject_type === 'application' ? { type: 'application', id: p!.subject_id, propertyId: p!.property_id, owner: false, tenant: false }
    : p!.subject_type === 'property' ? { type: 'property', id: p!.subject_id, propertyId: p!.subject_id, owner: true, tenant: false }
    : { type: 'owner_lead', id: p!.subject_id, propertyId: null, owner: false, tenant: false };
  if (p!.subject_type === 'owner_lead') {
    const [l] = await rows<{ pid: string | null; stage: string }>(tx, sql`select (property_setup->>'propertyId')::uuid as pid, stage from property.owner_leads where id = ${p!.subject_id}`);
    if (l?.pid && l.stage === 'signed') target = { type: 'property', id: l.pid, propertyId: l.pid, owner: true, tenant: false };
  }
  const cert = await PDFDocument.load(await certificateTx(tx, packetId));
  const attachments: { fileId: string }[] = [];
  for (const doc of docs) {
    const source = await getFile(db, tenantId, doc.t_file ?? doc.file_id);
    const bytes = source ? await readFileBytes(source) : null;
    if (!bytes) throw new OrgError(`The file of ${doc.title} is missing, so it cannot be completed. Tell the office.`, 'invalid');
    const body = doc.template_id ? await fillPdf(bytes, doc.mapping, { ...doc.filled, ...signatures }, { flatten: true, title: doc.title }) : bytes;
    const out = await PDFDocument.load(body, { ignoreEncryption: true });
    for (const page of await out.copyPages(cert, cert.getPageIndices())) out.addPage(page);
    out.setTitle(`${doc.title} (signed)`);
    out.setSubject(`Signed with Rent Hatch, ${p!.number}`);
    out.setProducer('Rent Hatch');
    out.setModificationDate(new Date());
    const signed = Buffer.from(await out.save());
    const fileId = await storeFile(tx, tenantId, null, { filename: `${doc.title} (signed ${p!.number}).pdf`, mime: 'application/pdf', bytes: signed }, 'property_document', false);
    const [row] = await rows<{ id: string }>(tx, sql`insert into property.documents (tenant_id, file_id, subject_type, subject_id, property_id, kind, title, share_owner, share_tenant, form_template_family, created_by)
      values (${tenantId}, ${fileId}, ${target.type}, ${target.id}, ${target.propertyId}, ${doc.kind ? DOC_KIND[doc.kind] : p!.subject_type === 'lease' ? 'lease' : 'agreement'}, ${`${doc.title} (signed)`.slice(0, 200)},
        ${target.owner}, ${target.tenant}, ${doc.family_id}, 'system') returning id`);
    await tx.execute(sql`update property.packet_documents set signed_file_id = ${fileId}, signed_sha256 = ${sha(signed)}, signed_document_id = ${row!.id} where id = ${doc.id}`);
    attachments.push({ fileId });
  }
  for (const s of signers) {
    await enqueueMessage(tx, tenantId, {
      key: `prop:sign-done:${packetId}:${s.email.toLowerCase()}`, type: 'prop_sign_completed', channel: 'email', toAddress: s.email, toName: s.name,
      meta: { ...(s.party_id ? { partyId: s.party_id } : {}), attachments, fields: { 'customer.name': s.name, 'customer.first_name': firstName(s.name), 'packet.title': p!.title } },
    });
  }
  await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `packet-done:${packetId}`, path: subjectPath(p!.subject_type, p!.subject_id),
    what: `Everyone signed ${p!.title} (${p!.number})` });
}

// ---------------------------------------------------------------- the office's side

export type PacketRow = {
  id: string; number: string; title: string; status: string; sentAt: string; completedAt: string | null; expiresOn: string; expired: boolean;
  documents: { id: string; title: string; signedDocumentId: string | null }[];
  signers: { id: string; name: string; role: SignerRole; email: string; status: string; signedAt: string | null; viewedAt: string | null; verified: boolean; declineReason: string | null; phone: string | null; viaWhatsapp: boolean }[];
};

/** The packets of a lease or owner, newest first. */
export function packetsFor(db: Db, tenantId: string, subject: FormSubject) {
  return run(db, tenantId, async (tx) => {
    const list = await rows<Omit<PacketRow, 'documents' | 'signers'>>(tx, sql`select id, number, title, status, to_char(created_at, 'YYYY-MM-DD') as "sentAt", to_char(completed_at, 'YYYY-MM-DD HH24:MI') as "completedAt",
      to_char(expires_at, 'YYYY-MM-DD') as "expiresOn", (status = 'sent' and expires_at <= now()) as expired
      from property.signing_packets where subject_type = ${subject.type} and subject_id = ${z.uuid().parse(subject.id)} order by created_at desc limit 50`);
    if (!list.length) return [] as PacketRow[];
    const ids = list.map((p) => p.id).join(',');
    const docs = await rows<{ packet_id: string; id: string; title: string; signedDocumentId: string | null }>(tx, sql`select packet_id, id, title, signed_document_id as "signedDocumentId"
      from property.packet_documents where packet_id = any(string_to_array(${ids}, ',')::uuid[]) order by sort`);
    // The phone is the person's on file (an owner lead's before they are a client), for sharing the link on WhatsApp.
    const signers = await rows<PacketRow['signers'][number] & { packet_id: string }>(tx, sql`select s.packet_id, s.id, s.name, s.role, s.email, s.status, to_char(s.signed_at, 'YYYY-MM-DD HH24:MI') as "signedAt",
      to_char(s.first_viewed_at, 'YYYY-MM-DD HH24:MI') as "viewedAt", s.verified_at is not null as verified, s.decline_reason as "declineReason",
      coalesce(c.phone, l.phone) as phone, (select (e.detail->>'via') = 'whatsapp' from property.packet_events e where e.signer_id = s.id and e.event = 'sent' order by e.at desc limit 1) is true as "viaWhatsapp"
      from property.packet_signers s join property.signing_packets p on p.id = s.packet_id and p.tenant_id = s.tenant_id
      left join public.customers c on c.id = s.party_id and c.tenant_id = s.tenant_id
      left join property.owner_leads l on p.subject_type = 'owner_lead' and l.id = p.subject_id and l.tenant_id = p.tenant_id and s.role = 'owner'
      where s.packet_id = any(string_to_array(${ids}, ',')::uuid[]) order by s.sort, s.name`);
    return list.map((p) => ({ ...p, documents: docs.filter((x) => x.packet_id === p.id), signers: signers.filter((x) => x.packet_id === p.id) }));
  });
}

/** A signer's link, for the team to copy and send another way. Only while it can still be used. */
export function signerLink(db: Db, tenantId: string, actor: Actor, signerId: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const [s] = await rows<{ sealed: string | null; status: string; packet_status: string; expired: boolean }>(tx, sql`select s.token_sealed as sealed, s.status, p.status as packet_status, p.expires_at <= now() as expired
      from property.packet_signers s join property.signing_packets p on p.id = s.packet_id and p.tenant_id = s.tenant_id where s.id = ${z.uuid().parse(signerId)}`);
    if (!s?.sealed || s.status !== 'sent' || s.packet_status !== 'sent' || s.expired) throw new OrgError('This signer has no open link.', 'invalid');
    try { return linkOf(decryptSecret(s.sealed, undefined, seal(tenantId, signerId))); } catch { throw new OrgError('The link cannot be shown any more. Cancel and send the forms again.', 'invalid'); }
  });
}

/** Cancel a packet that is not finished. Nothing signed is undone; open links stop working. */
export function voidPacket(db: Db, tenantId: string, actor: Actor, packetId: string, reason: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const why = z.string().trim().min(3, 'Say why it is cancelled.').max(450).parse(reason);
    const r = await rows(tx, sql`update property.signing_packets set status = 'void', void_reason = ${why} where id = ${z.uuid().parse(packetId)} and status = 'sent' returning id`);
    if (!r.length) throw new OrgError('Only a packet still waiting for signatures can be cancelled.', 'invalid');
    await tx.execute(sql`update property.packet_signers set status = 'void' where packet_id = ${packetId} and status in ('waiting','sent')`);
    await event(tx, tenantId, packetId, null, 'voided', { detail: { by: actor.userId, reason: why } });
    await audit(tx, tenantId, actor, { type: 'signing_packet', id: packetId }, 'signing.voided', { reason: why });
  });
}

/** The full history of a packet, for the office. */
export function packetHistory(db: Db, tenantId: string, packetId: string) {
  return run(db, tenantId, (tx) => rows<EventRow & { detail: Record<string, unknown> }>(tx, sql`select to_char(e.at, 'YYYY-MM-DD HH24:MI:SS') as at, e.event, s.name as who, e.ip, e.detail
    from property.packet_events e left join property.packet_signers s on s.id = e.signer_id and s.tenant_id = e.tenant_id where e.packet_id = ${z.uuid().parse(packetId)} order by e.at, e.id`));
}

/** Worker: one reminder to each signer still waiting after the days in Settings. */
export function remindSigners(db: Db, tenantId: string, asOf: Date = new Date()) {
  return run(db, tenantId, async (tx) => {
    const days = await settingTx(tx, P.signReminderDays);
    if (!days) return 0;
    const due = await rows<{ id: string; packet_id: string; name: string; email: string; party_id: string | null; sealed: string | null; title: string }>(tx, sql`
      select s.id, s.packet_id, s.name, s.email, s.party_id, s.token_sealed as sealed, p.title from property.packet_signers s join property.signing_packets p on p.id = s.packet_id and p.tenant_id = s.tenant_id
      where s.status = 'sent' and s.reminded_at is null and p.status = 'sent' and p.expires_at > now() + interval '1 day'
        and (select max(e.at) from property.packet_events e where e.signer_id = s.id and e.event = 'sent') < ${asOf.toISOString()}::timestamptz - make_interval(days => ${days}) limit 500`);
    let n = 0;
    for (const s of due) {
      let token: string;
      try { token = decryptSecret(s.sealed!, undefined, seal(tenantId, s.id)); } catch { continue; }
      await enqueueMessage(tx, tenantId, {
        key: `prop:sign-remind:${s.id}`, type: 'prop_sign_reminder', channel: 'email', toAddress: s.email, toName: s.name,
        meta: { ...(s.party_id ? { partyId: s.party_id } : {}), fields: { 'customer.name': s.name, 'customer.first_name': firstName(s.name), 'packet.title': s.title, sign_link: linkOf(token) } },
      });
      await tx.execute(sql`update property.packet_signers set reminded_at = now() where id = ${s.id}`);
      await event(tx, tenantId, s.packet_id, s.id, 'reminded');
      n++;
    }
    return n;
  });
}

/** Anyone can check a signed copy: is it exactly what was signed? Nothing of its content is shown. */
export async function verifySignedCopy(db: Db, bytes: Buffer) {
  if (!bytes.length || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false as const, reason: 'not_pdf' as const };
  const [r] = await db.execute<{ business: string; title: string; packet_number: string; completed_at: string; signers: string[] }>(sql`select business, title, packet_number, to_char(completed_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC' as completed_at, signers from property.signed_copy_for_sha(${sha(bytes)})`);
  return r ? { ok: true as const, ...r } : { ok: false as const, reason: 'unknown' as const };
}

/** The TREC forms this workspace has, for the setup list on the forms page. */
export function regulatorFormStatus(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const have = await rows<{ id: string; catalog_key: string; effective_on: string | null }>(tx, sql`select id, catalog_key, effective_on::text from property.form_templates where active and catalog_key is not null`);
    return REGULATOR_FORMS.map((f) => {
      const t = have.find((x) => x.catalog_key === f.key);
      return { ...f, templateId: t?.id ?? null, status: !t ? 'missing' as const : !t.effective_on || t.effective_on < f.effectiveOn ? 'outdated' as const : 'current' as const };
    });
  });
}

/** Whether signers confirm their email with a code (Property settings): said in the WhatsApp message. */
export function signCodeRequired(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => settingTx(tx, P.signCodeRequired));
}
