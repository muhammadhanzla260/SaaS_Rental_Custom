/**
 * Sends the property message queue. The worker calls this every minute with the owner connection (to see
 * every workspace's due messages) and the app connection (one workspace at a time). A message is claimed
 * before it is sent, so two workers never send it twice.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { decryptSecret } from '@rental/platform-db';
import { mailAccounts, smsAccounts } from '@rental/platform-db/schema';
import { getFile, readFileBytes } from '@rental/platform';
import type { Db } from '../db';
import { renderPropertyMessage } from '../domain/render';
import { run } from './run';

type Smtp = { host: string | null; port: number; security: string; username: string | null; password: string | null; fromName: string | null; fromEmail: string | null };
export type OutgoingMail = { from: string; to: string; replyTo?: string; subject: string; html: string; text: string; ref: string; attachments?: { filename: string; content: Buffer; contentType: string }[] };
/** How mail and texts really leave; the worker passes @rental/messaging's transport. */
export type Senders = {
  mail: (account: { mode: string; smtp: Smtp } | null, mail: OutgoingMail) => Promise<{ ref: string }>;
  sms: (account: { provider: string; sendingNumber: string | null; accountId: string | null; secret: string | null } | null, to: string, body: string) => Promise<{ ref: string }>;
};

const MAX_ATTEMPTS = 4;
type Msg = {
  type: string; channel: 'email' | 'sms'; to: string | null; name: string | null; key: string; attempts: number;
  meta: { fields?: Record<string, string>; attachments?: { fileId: string }[] }; business: string; phone: string | null; email: string | null;
};
const quoted = (s: string) => `"${s.replace(/["\r\n]/g, '')}"`;

async function sendOne(db: Db, tenantId: string, id: string, senders: Senders): Promise<'sent' | 'skipped' | 'retrying' | 'failed'> {
  // Read, send, then write: no transaction stays open while a mail server is slow.
  const { m, mail, sms } = await run(db, tenantId, async (tx) => {
    const [row] = Array.from(await tx.execute<Msg>(sql`select m.type, m.channel, m.to_address as "to", m.to_name as name, m.idempotency_key as key, m.attempts, m.meta, t.name as business, t.phone, t.email::text as email
      from public.messages m join public.tenants t on t.id = m.tenant_id where m.id = ${id}`));
    const [mailRow] = await tx.select().from(mailAccounts).where(and(eq(mailAccounts.tenantId, tenantId), isNull(mailAccounts.locationId))).limit(1);
    const [smsRow] = await tx.select().from(smsAccounts).where(eq(smsAccounts.tenantId, tenantId)).limit(1);
    return { m: row!, mail: mailRow, sms: smsRow };
  });
  const done = (status: 'sent' | 'skipped' | 'queued' | 'failed', v: { error?: string; ref?: string; subject?: string; html?: string; text?: string } = {}) =>
    run(db, tenantId, (tx) => tx.execute(sql`update public.messages set status = ${status}, updated_at = now(), last_error = ${v.error?.slice(0, 1000) ?? null}, provider_ref = coalesce(${v.ref ?? null}, provider_ref),
      sent_at = case when ${status === 'sent'} then now() else sent_at end, subject = coalesce(${v.subject ?? null}, subject), html = coalesce(${v.html ?? null}, html), text = coalesce(${v.text ?? null}, text),
      scheduled_for = case when ${status === 'queued'} then now() + make_interval(mins => ${5 * 3 ** Math.max(0, m.attempts - 1)}) else scheduled_for end where id = ${id}`));
  const out = renderPropertyMessage(m.type, m.channel, { 'org.name': m.business, 'org.phone': m.phone ?? '', 'org.email': m.email ?? '', ...(m.meta.fields ?? {}) }, m.business);
  if (!out || !m.to) {
    await done('skipped', { error: !out ? 'No wording for this message' : m.channel === 'sms' ? 'No mobile number' : 'No email address' });
    return 'skipped';
  }
  let ref: string;
  try {
    if (m.channel === 'sms') {
      const account = sms ? { provider: sms.provider, sendingNumber: sms.sendingNumber, accountId: sms.accountId, secret: sms.secretEnc ? decryptSecret(sms.secretEnc) : null } : null;
      ref = (await senders.sms(account, m.to, out.text)).ref;
    } else {
      const attachments: NonNullable<OutgoingMail['attachments']> = [];
      for (const a of m.meta.attachments ?? []) {
        const f = await getFile(db, tenantId, a.fileId);
        const bytes = f ? await readFileBytes(f) : null;
        if (f && bytes) attachments.push({ filename: f.filename, content: bytes, contentType: f.mime });
      }
      const own = mail?.mode === 'smtp' ? mail : null;
      const from = own?.fromEmail || process.env.PLATFORM_MAIL_FROM?.match(/<([^>]+)>/)?.[1] || 'no-reply@localhost';
      const account = own ? { mode: 'smtp', smtp: { host: own.host, port: own.port, security: own.security, username: own.username, password: own.secretEnc ? decryptSecret(own.secretEnc) : null, fromName: own.fromName, fromEmail: own.fromEmail } } : null;
      ref = (await senders.mail(account, {
        from: `${quoted(mail?.fromName || m.business)} <${from}>`, to: m.name ? `${quoted(m.name)} <${m.to}>` : m.to, replyTo: mail?.replyTo || m.email || undefined,
        subject: out.subject, html: out.html, text: out.text, ref: m.key, attachments,
      })).ref;
    }
  } catch (e) {
    const err = e as Error & { permanent?: boolean };
    const again = !err.permanent && m.attempts < MAX_ATTEMPTS;
    await done(again ? 'queued' : 'failed', { error: err.message, ...out });
    return again ? 'retrying' : 'failed';
  }
  // Outside the try: a message that left is never put back in the queue because the note about it failed.
  await done('sent', { ref, ...out });
  return 'sent';
}

/** Send what is due, oldest first; `tenantId` limits it to one workspace. Suspended and closed workspaces are left alone. */
export async function dispatchPropertyMessages(ownerDb: Db, appDb: Db, senders: Senders, { limit = 200, tenantId = null }: { limit?: number; tenantId?: string | null } = {}) {
  // Stopped in the middle of a send: try again after half an hour, then leave it for a person to check.
  await ownerDb.execute(sql`update public.messages set status = case when attempts >= 3 then 'failed' else 'queued' end, updated_at = now(),
      last_error = case when attempts >= 3 then 'Sending was interrupted several times; check it arrived before sending it again.' else last_error end
    where status = 'sending' and updated_at < now() - interval '30 minutes'`);
  const tally: Record<string, number> = {};
  for (let i = 0; i < limit; i++) {
    const [c] = Array.from(await ownerDb.execute<{ tenant_id: string; id: string }>(sql`update public.messages set status = 'sending', attempts = attempts + 1, updated_at = now()
      where (tenant_id, id) in (select m.tenant_id, m.id from public.messages m join public.tenants t on t.id = m.tenant_id
        where m.status = 'queued' and m.scheduled_for <= now() and (${tenantId}::uuid is null or m.tenant_id = ${tenantId}::uuid) and t.status in ('active','trial','past_due') order by m.scheduled_for limit 1 for update of m skip locked)
      returning tenant_id, id`));
    if (!c) break;
    let r: string;
    // "unrecorded" stays "sending" and is picked up above later.
    try { r = await sendOne(appDb, c.tenant_id, c.id, senders); } catch { r = 'unrecorded'; }
    tally[r] = (tally[r] ?? 0) + 1;
  }
  return tally;
}
