/**
 * The proposal and management agreement by link. One press sends the owner a private link; they read the
 * document and sign by typing their name, or say no with a reason. Their answer moves the lead by itself,
 * and signing does the next steps: the owner and home on the books, onboarding started, the repair reserve
 * asked for and the owner's login sent. Every step can still be done by hand (owner-leads.ts).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerSchema } from '@rental/kernel';
import { type Actor, audit, enqueueMessage, getFile, OrgError, readFileBytes, storeFile } from '@rental/platform';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import type { Db, Tx } from '../db';
import { P } from '../domain/settings';
import { requestOwnerContributionTx } from './bills';
import { payLinkTx, refundTextTx } from './owner-pay-link';
import { settingTx } from './config';
import { appUrl, notifyApproversTx } from './notices';
import { onlineBlockTx } from './online';
import { formsBlockTx } from './forms';
import { createChecklistTx, issueProposalTx, recordLeadIabsTx, type Proposal } from './onboarding';
import { type LeadSetup, leadUseMissingTx, moveOwnerLeadTx, SETUP_DEFAULTS } from './owner-leads';
import { renderPdf } from './pdf';
import { invitePortalTx } from './portal';
import { run } from './run';
import { openLinkOnly } from './link-open';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const sealContext = (tenantId: string, id: string) => `owner-agreement:${tenantId}:${id}`;
const linkOf = (token: string) => `${appUrl()}/proposal/${token}`;
const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** What the owner agreed to, frozen when the link is sent. */
type Terms = {
  name: string; email: string; phone: string | null; address: string; city: string; region: string;
  feeBp: number; minimumMinor: number; reserveMinor: number;
  proposal: Pick<Proposal, 'rentMinor' | 'lowMinor' | 'highMinor' | 'makeReadyMinor' | 'makeReadyDays' | 'fees'>;
  text: string; iabsUrl: string | null;
};

type LeadRow = { name: string; email: string | null; phone: string | null; address: string | null; stage: string; setup: LeadSetup | null; iabs: boolean };
const leadTx = async (tx: Tx, id: string) => (await rows<LeadRow>(tx, sql`select name, email, phone, property_address as address, stage, property_setup as setup, iabs_given_at is not null as iabs
  from property.owner_leads where id = ${z.uuid().parse(id)} for update`))[0];

/** The line the starting wording ends with; counsel's wording replaces it. */
export const PLACEHOLDER_MARK = '[Placeholder wording';

const sendSchema = z.object({ rentMinor: z.number().int().positive().nullish() });

/** Make the proposal with the agreement in it and email the owner a private link. A new one replaces the last. */
export function sendOwnerAgreement(db: Db, tenantId: string, actor: Actor, leadId: string, input: z.input<typeof sendSchema> = {}) {
  const p = sendSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const l = await leadTx(tx, leadId);
    if (!l) throw new OrgError('Lead not found.', 'not_found');
    if (l.stage === 'signed') throw new OrgError('This owner already signed.', 'conflict');
    if (l.stage === 'lost') throw new OrgError('Reopen the lead first.', 'invalid');
    if (!l.email) throw new OrgError('Add the owner\'s email first (Contact and property).', 'invalid');
    if (!l.address) throw new OrgError('Add the street of the home first (Contact and property).', 'invalid');
    const missingUse = await leadUseMissingTx(tx, leadId);
    if (missingUse) throw new OrgError(missingUse, 'invalid');
    // Checked now, so a bad phone number never stops the owner at the moment they sign.
    const [first, ...rest] = l.name.split(/\s+/);
    const person = customerSchema.safeParse({ firstName: first, lastName: rest.join(' ') || first, email: l.email, phone: l.phone ?? undefined, address: { country: 'US' } });
    if (!person.success) throw new OrgError(`${person.error.issues[0]?.message ?? 'Check the contact details.'} Fix it under Contact and property first.`, 'invalid');

    const text = await settingTx(tx, P.ownerAgreementText);
    // QA DR (PR 27): an owner must never be sent the starting wording, nor asked for money they cannot send.
    if (text.includes(PLACEHOLDER_MARK)) throw new OrgError('The management agreement still has its starting wording. Have your lawyer approve it, then put the final wording in Settings, under Signing up owners, before sending.', 'invalid');
    if ((await onlineBlockTx(tx, tenantId, { property_id: '', certified_funds_only: false })) && !(await settingTx(tx, P.payInstructions)).trim()) {
      throw new OrgError('The owner needs to know how to pay the repair reserve. Turn on online payments, or add how to pay you by check or bank transfer in Settings, under Signing up owners.', 'invalid');
    }
    // The proposal is the management agreement; any other form required for signing up an owner is done first (QA QM-F-01).
    const forms = await formsBlockTx(tx, { type: 'owner_lead', id: leadId }, { except: ['owner_agreement'] });
    if (forms) throw new OrgError(`${forms} Send them to sign first, or upload the copies signed elsewhere.`, 'invalid');
    const iabsUrl = (await settingTx(tx, P.iabsUrl)) || null;
    const s = l.setup ?? {};
    const { fileId, bytes, proposal } = await issueProposalTx(tx, tenantId, actor, leadId, { sentVia: 'email', rentMinor: p.rentMinor }, text);
    const terms: Terms = {
      name: l.name, email: l.email, phone: l.phone, address: l.address, city: s.city || SETUP_DEFAULTS.city, region: s.region?.length === 2 ? s.region : SETUP_DEFAULTS.region,
      feeBp: s.feeBp ?? (await settingTx(tx, P.managementBp)), minimumMinor: s.minimumMinor ?? (await settingTx(tx, P.minimumFeeMinor)), reserveMinor: s.reserveMinor ?? (await settingTx(tx, P.reserveMinor)),
      proposal: { rentMinor: proposal.rentMinor, lowMinor: proposal.lowMinor, highMinor: proposal.highMinor, makeReadyMinor: proposal.makeReadyMinor, makeReadyDays: proposal.makeReadyDays, fees: proposal.fees },
      text, iabsUrl,
    };
    await tx.execute(sql`update property.owner_agreements set status = 'void' where lead_id = ${leadId} and status = 'sent'`);
    const token = randomBytes(24).toString('base64url');
    const days = await settingTx(tx, P.signLinkDays);
    const id = randomUUID();
    await tx.execute(sql`insert into property.owner_agreements (tenant_id, id, lead_id, token_hash, token_sealed, token_expires, file_id, document_sha256, terms, created_by)
      values (${tenantId}, ${id}, ${leadId}, ${sha(token)}, ${encryptSecret(token, undefined, sealContext(tenantId, id))}, now() + make_interval(days => ${days}), ${fileId}, ${sha(bytes)},
        ${JSON.stringify(terms)}::text::jsonb, ${actor.userId})`);
    await enqueueMessage(tx, tenantId, {
      key: `prop:owner-agreement:${id}`, type: 'prop_owner_agreement', channel: 'email', toAddress: l.email, toName: l.name,
      meta: { fields: { 'customer.name': l.name, 'customer.first_name': firstName(l.name), 'property.name': l.address, agreement_link: linkOf(token), 'sign.days': String(days),
        'iabs.text': iabsUrl ? `Texas law asks us to give you this notice about brokerage services: ${iabsUrl}` : '' } },
    });
    if (iabsUrl && !l.iabs) await recordLeadIabsTx(tx, tenantId, actor, leadId, 'email');
    await audit(tx, tenantId, actor, { type: 'owner_lead', id: leadId }, 'owner_agreement.sent', { agreementId: id });
    return { id, link: linkOf(token) };
  });
}

export type LeadAgreement = {
  id: string; status: 'sent' | 'signed' | 'declined' | 'void'; expired: boolean; sentAt: string; expiresOn: string; viewedAt: string | null;
  signedAt: string | null; signer: string | null; signerTitle: string | null; declinedAt: string | null; declineReason: string | null;
  link: string | null; mail: string | null;
};

/** Where the latest link stands, for the lead page. The link itself only while it can still be used. */
export function leadAgreement(db: Db, tenantId: string, leadId: string): Promise<LeadAgreement | null> {
  return run(db, tenantId, async (tx) => {
    const [a] = await rows<Omit<LeadAgreement, 'link'> & { sealed: string }>(tx, sql`select a.id, a.status, (a.status = 'sent' and a.token_expires <= now()) as expired,
        to_char(a.created_at, 'YYYY-MM-DD HH24:MI') as "sentAt", to_char(a.token_expires, 'YYYY-MM-DD') as "expiresOn", to_char(a.first_viewed_at, 'YYYY-MM-DD HH24:MI') as "viewedAt",
        to_char(a.signed_at, 'YYYY-MM-DD HH24:MI') as "signedAt", a.signer_name as signer, a.signer_title as "signerTitle",
        to_char(a.declined_at, 'YYYY-MM-DD HH24:MI') as "declinedAt", a.decline_reason as "declineReason", a.token_sealed as sealed,
        (select m.status from public.messages m where m.tenant_id = a.tenant_id and m.idempotency_key = 'prop:owner-agreement:' || a.id) as mail
      from property.owner_agreements a where a.lead_id = ${z.uuid().parse(leadId)} order by a.created_at desc limit 1`);
    if (!a) return null;
    const { sealed, ...view } = a;
    let link: string | null = null;
    if (a.status === 'sent' && !a.expired) {
      try { link = linkOf(decryptSecret(sealed, undefined, sealContext(tenantId, a.id))); } catch { /* The key changed: a new one can be sent. */ }
    }
    return { ...view, link };
  });
}

// ---------------------------------------------------------------- the owner's side of the link

async function byToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [r] = await db.execute<{ tenant_id: string; agreement_id: string }>(sql`select * from property.owner_agreement_for_token(${sha(token)})`);
  return openLinkOnly(db, r);
}

type Row = {
  id: string; lead_id: string; status: 'sent' | 'signed' | 'declined'; file_id: string; document_sha256: string; terms: Terms; signer_name: string | null; signed_at: string | null;
  business: string; business_phone: string | null; business_email: string | null;
};
const loadTx = async (tx: Tx, id: string, lock = false) => (await rows<Row>(tx, sql`select a.id, a.lead_id, a.status, a.file_id, a.document_sha256, a.terms, a.signer_name,
    to_char(a.signed_at, 'YYYY-MM-DD HH24:MI TZ') as signed_at, t.name as business, t.phone as business_phone, t.email::text as business_email
  from property.owner_agreements a join public.tenants t on t.id = a.tenant_id where a.id = ${id} ${lock ? sql`for update of a` : sql``}`))[0];

/** What the owner sees. Once signed, also the repair reserve to pay: the same link takes them from reading to paying. */
export async function ownerAgreementView(db: Db, token: string) {
  const ref = await byToken(db, token);
  if (!ref) return null;
  return run(db, ref.tenant_id, async (tx) => {
    const a = await loadTx(tx, ref.agreement_id);
    if (!a) return null;
    const refund = a.terms.reserveMinor > 0 ? await refundTextTx(tx, true) : '';
    const [c] = a.status !== 'signed' ? [] : await rows<{ id: string; amount: string; status: string }>(tx, sql`select c.id, c.amount_minor::text as amount, c.status
      from property.owner_leads o join property.owner_contributions c on c.property_id = (o.property_setup->>'propertyId')::uuid and c.owner_party_id = o.owner_party_id and c.tenant_id = o.tenant_id
      where o.id = ${a.lead_id} and c.is_reserve and c.status <> 'cancelled' order by c.requested_at desc limit 1`);
    const [lead] = await rows<{ stage: string }>(tx, sql`select stage from property.owner_leads where id = ${a.lead_id}`);
    return { ...a, tenantId: ref.tenant_id, refund, signedUp: lead?.stage === 'signed', reserve: c ? { amount: Number(c.amount), paid: c.status === 'received', link: await payLinkTx(tx, ref.tenant_id, c.id) } : null };
  });
}

/** Noted once, from the owner's browser (a mail scanner fetching the link does not count). */
export async function markOwnerAgreementViewed(db: Db, token: string) {
  const ref = await byToken(db, token);
  if (!ref) return;
  await run(db, ref.tenant_id, async (tx) => {
    const [a] = await rows<{ lead_id: string }>(tx, sql`update property.owner_agreements set first_viewed_at = now()
      where id = ${ref.agreement_id} and first_viewed_at is null and status = 'sent' returning lead_id`);
    if (a) await audit(tx, ref.tenant_id, { type: 'customer' }, { type: 'owner_lead', id: a.lead_id }, 'owner_agreement.opened');
  });
}

/** The document to read before signing, and to keep afterwards. */
export async function ownerAgreementDocument(db: Db, token: string) {
  const ref = await byToken(db, token);
  const a = ref ? await run(db, ref.tenant_id, (tx) => loadTx(tx, ref.agreement_id)) : null;
  const f = a && ref ? await getFile(db, ref.tenant_id, a.file_id) : null;
  const bytes = f ? await readFileBytes(f) : null;
  return f && bytes ? { filename: f.filename, mime: f.mime, bytes } : null;
}

/** Words of a name, ignoring case, accents, punctuation and anything in brackets. */
const words = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).filter(Boolean);

export async function signOwnerAgreement(db: Db, token: string, input: { name: string; title?: string | null; agree: boolean; ip: string | null }) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link is not valid any more. Ask for a new one.', 'not_found');
  const name = z.string().trim().min(3, 'Type your full name to sign.').max(120).parse(input.name);
  const title = z.string().trim().max(120).nullish().parse(input.title) || null;
  if (!input.agree) throw new OrgError('Tick the box to sign.', 'invalid');
  const doc = await ownerAgreementDocument(db, token);
  const tenantId = ref.tenant_id;
  return run(db, tenantId, async (tx) => {
    const a = await loadTx(tx, ref.agreement_id, true);
    if (!a) throw new OrgError('Not found.', 'not_found');
    if (a.status !== 'sent') throw new OrgError(a.status === 'signed' ? 'This agreement was already signed.' : 'This proposal was already answered.', 'conflict');
    if (!doc || sha(doc.bytes) !== a.document_sha256) throw new OrgError('The document changed after it was sent. Ask for a new link.', 'conflict');
    const typed = new Set(words(name));
    // Someone signing for a company or trust says so; the team checks their authority in onboarding.
    if (!title && !words(a.terms.name).every((w) => typed.has(w))) {
      throw new OrgError(`Type your full name as it is on the proposal (${a.terms.name}). Signing for a company or trust? Fill in your title too.`, 'invalid');
    }
    const actor: Actor = { type: 'customer', userId: `lead:${a.lead_id}` };
    await tx.execute(sql`update property.owner_agreements set status = 'signed', signer_name = ${name}, signer_title = ${title}, signer_ip = ${input.ip}, signed_at = now(),
      first_viewed_at = coalesce(first_viewed_at, now()) where id = ${a.id}`);
    // The home goes on the books with the terms that were signed, even if the lead was edited since.
    const t = a.terms;
    await tx.execute(sql`update property.owner_leads set email = ${t.email}, phone = ${t.phone}, property_address = ${t.address},
      property_setup = coalesce(property_setup, '{}'::jsonb) || ${JSON.stringify({ city: t.city, region: t.region, feeBp: t.feeBp, minimumMinor: t.minimumMinor, reserveMinor: t.reserveMinor })}::text::jsonb
      where id = ${a.lead_id}`);
    // Every other form required for signing up an owner must be done too, also one made required after the
    // proposal went out (QA JG-F-03). Until then the signed agreement waits on the lead, and the team is told.
    const block = await formsBlockTx(tx, { type: 'owner_lead', id: a.lead_id });
    let propertyId: string | null = null;
    if (!block) {
      await moveOwnerLeadTx(tx, tenantId, actor, a.lead_id, { stage: 'signed' }, { formsChecked: true });
      propertyId = await nextStepsTx(tx, tenantId, actor, a.lead_id);
    }
    const pdf = renderPdf({
      title: 'Signature certificate',
      subtitle: [`${a.business} · ${t.address}`, 'Signed electronically with Rent Hatch: the signer agreed to sign electronically, typed their name and ticked to sign.'],
      footer: 'Certificate for the management agreement',
      blocks: [{ kind: 'pairs', pairs: [
        ['Document', 'Management proposal and agreement'], ['Document fingerprint (SHA-256)', `${a.document_sha256.slice(0, 32)}…`], ['Signed by', name],
        ...(title ? [['Signing as', title] as [string, string]] : []), ['Owner on the proposal', t.name], ['Link sent to', t.email],
        ['Signed at (UTC)', new Date().toISOString().replace('T', ' ').slice(0, 19)], ['IP address', input.ip ?? 'not recorded'],
      ] }],
    });
    {
      // On the home once it is on the books (the owner sees it); on the lead while other forms are still to sign.
      const certificate = await storeFile(tx, tenantId, null, { filename: 'signature-certificate-management-agreement.pdf', mime: 'application/pdf', bytes: pdf }, 'property_document', false);
      for (const [file, label] of [[a.file_id, 'Management agreement (signed)'], [certificate, 'Signature certificate, management agreement']] as const) {
        await tx.execute(sql`insert into property.documents (tenant_id, file_id, subject_type, subject_id, property_id, kind, title, share_owner, share_tenant, created_by)
          values (${tenantId}, ${file}, ${propertyId ? 'property' : 'owner_lead'}, ${propertyId ?? a.lead_id}, ${propertyId}, 'agreement', ${label}, ${!!propertyId}, false, ${actor.userId!})`);
      }
    }
    await audit(tx, tenantId, actor, { type: 'owner_lead', id: a.lead_id }, 'owner_agreement.signed', { agreementId: a.id });
    if (block) {
      await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `agreement-waiting:${a.id}`, path: `/owner-leads/${a.lead_id}`,
        what: `${t.name} signed the management agreement but is not signed up yet. ${block}` });
    }
    else await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `agreement-signed:${a.id}`, path: `/owner-leads/${a.lead_id}`, what: `${name}${title ? ` (${title})` : ''} signed the management agreement for ${t.address}` });
    return { propertyId, signedUp: !block };
  });
}

export async function declineOwnerAgreement(db: Db, token: string, reason: string) {
  const ref = await byToken(db, token);
  if (!ref) throw new OrgError('This link is not valid any more.', 'not_found');
  const why = z.string().trim().min(3, 'Tell us why in a few words.').max(450, 'Keep it under 450 characters.').parse(reason);
  return run(db, ref.tenant_id, async (tx) => {
    const a = await loadTx(tx, ref.agreement_id, true);
    if (!a || a.status !== 'sent') throw new OrgError('This proposal was already answered.', 'conflict');
    const actor: Actor = { type: 'customer', userId: `lead:${a.lead_id}` };
    await tx.execute(sql`update property.owner_agreements set status = 'declined', declined_at = now(), decline_reason = ${why}, first_viewed_at = coalesce(first_viewed_at, now()) where id = ${a.id}`);
    await moveOwnerLeadTx(tx, ref.tenant_id, actor, a.lead_id, { stage: 'lost', lostReason: `Said no online: ${why}` });
    await notifyApproversTx(tx, ref.tenant_id, { type: 'prop_deadline', key: `agreement-declined:${a.id}`, path: `/owner-leads/${a.lead_id}`, what: `${a.terms.name} turned down the proposal for ${a.terms.address}: ${why}` });
  });
}

// ---------------------------------------------------------------- what signing sets off

/** Onboarding, the repair reserve and the owner's login. Each part is skipped when it is already there. */
export async function nextStepsTx(tx: Tx, tenantId: string, actor: Actor, leadId: string): Promise<string | null> {
  const [l] = await rows<{ party: string; property_id: string | null; property: string | null; reserve: string | null; email: string | null; person: string; address: string | null }>(tx, sql`
    select o.owner_party_id as party, p.id as property_id, p.name as property, m.reserve_target_minor::text as reserve, c.email::text as email, c.display_name as person, o.property_address as address
    from property.owner_leads o join public.customers c on c.id = o.owner_party_id and c.tenant_id = o.tenant_id
    left join property.properties p on p.id = (o.property_setup->>'propertyId')::uuid and p.tenant_id = o.tenant_id
    left join property.management_agreements m on m.property_id = p.id and m.tenant_id = p.tenant_id and m.status = 'active'
    where o.id = ${leadId} limit 1`);
  if (!l) return null;
  const propertyId = l.property_id;
  if (propertyId) {
    // Papers signed while the owner was still a lead (the agreement, forms signed in packets or elsewhere) go with the
    // home now, shared with the owner (QA QM-FINAL-01). A document's subject never changes, so the home gets its own copy.
    await tx.execute(sql`insert into property.documents (tenant_id, file_id, subject_type, subject_id, property_id, kind, title, share_owner, share_tenant, form_template_family, created_by)
      select d.tenant_id, d.file_id, 'property', ${propertyId}, ${propertyId}, d.kind, d.title, true, false, d.form_template_family, 'system'
      from property.documents d where d.subject_type = 'owner_lead' and d.subject_id = ${leadId} and d.removed_at is null
        and (d.kind = 'agreement' or d.form_template_family is not null)
        and not exists (select 1 from property.documents x where x.subject_type = 'property' and x.subject_id = ${propertyId} and x.file_id = d.file_id and x.removed_at is null)`);
  }
  if (!(await settingTx(tx, P.signedNextSteps))) return propertyId;
  const [access] = await rows(tx, sql`select 1 from property.portal_access where party_id = ${l.party} and kind = 'owner' and revoked_at is null and (accepted_at is not null or expires_at > now()) limit 1`);
  if (propertyId) {
    await createChecklistTx(tx, tenantId, 'system', { kind: 'owner_onboarding', subjectType: 'property', subjectId: propertyId, title: `Onboarding: ${l.property}` });
    const [asked] = await rows(tx, sql`select 1 from property.owner_contributions where property_id = ${propertyId} and status <> 'cancelled' limit 1`);
    if (Number(l.reserve ?? 0) > 0 && !asked) {
      await requestOwnerContributionTx(tx, tenantId, actor, 'system', { propertyId, amountMinor: Number(l.reserve), reason: 'Repair reserve, kept in trust for your home', isReserve: true });
    }
  }
  if (l.email && !access) {
    const invite = await invitePortalTx(tx, tenantId, actor, l.party, 'owner');
    await enqueueMessage(tx, tenantId, {
      key: `prop:owner-welcome:${leadId}`, type: 'prop_owner_welcome', channel: 'email', toAddress: invite.email, toName: invite.name,
      meta: { partyId: l.party, fields: { 'customer.name': l.person, 'customer.first_name': firstName(l.person), 'property.name': l.property ?? l.address ?? 'your home', invite_link: `${appUrl()}/owner-invite/${invite.token}` } },
    });
  }
  return propertyId;
}

/** Signed on paper or in person: a team member records it, and the same next steps follow. */
export function markOwnerLeadSigned(db: Db, tenantId: string, actor: Actor, leadId: string) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const missingUse = await leadUseMissingTx(tx, z.uuid().parse(leadId));
    if (missingUse) throw new OrgError(missingUse, 'invalid');
    await moveOwnerLeadTx(tx, tenantId, actor, leadId, { stage: 'signed' });
    return { propertyId: await nextStepsTx(tx, tenantId, actor, leadId) };
  });
}

/** Owners who have not answered: a reminder after 3 days and another after 10 (worker; each goes once). */
export function remindOwnerAgreements(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    if ((await settingTx(tx, P.noticesOff)).includes('prop_owner_agreement_reminder')) return 0;
    const open = await rows<{ id: string; sealed: string; terms: Terms; days: number }>(tx, sql`select id, token_sealed as sealed, terms, floor(extract(epoch from now() - created_at) / 86400)::int as days
      from property.owner_agreements where status = 'sent' and token_expires > now() + interval '1 day' and created_at < now() - interval '3 days' limit 1000`);
    let n = 0;
    for (const a of open) {
      let token: string;
      try { token = decryptSecret(a.sealed, undefined, sealContext(tenantId, a.id)); } catch { continue; }
      const row = await enqueueMessage(tx, tenantId, {
        key: `prop:owner-agreement:${a.id}:remind:${a.days >= 10 ? 2 : 1}`, type: 'prop_owner_agreement_reminder', channel: 'email', toAddress: a.terms.email, toName: a.terms.name,
        meta: { fields: { 'customer.name': a.terms.name, 'customer.first_name': firstName(a.terms.name), 'property.name': a.terms.address, agreement_link: linkOf(token) } },
      });
      if (row) n++;
    }
    return n;
  });
}
