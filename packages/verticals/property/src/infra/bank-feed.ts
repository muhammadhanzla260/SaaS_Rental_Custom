/**
 * Bank feeds (Plaid). A team member connects the bank once; transactions then flow in on every sync
 * (a button, and the hourly job). They are used two ways, and never post to the books by themselves:
 *  - the deposit check: a deposit into the trust account that matches undeposited checks or money
 *    orders marks them deposited on the bank's date;
 *  - month end: the month's lines become the bank statement, through the normal import and its checks.
 *
 * Calls to Plaid are made outside database transactions; only the results are written in one.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { money, parseMajor, toMajorString } from '@rental/kernel';
import type { Db, Tx } from '../db';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { createLinkToken, exchangePublicToken, getAccounts, PlaidError, plaidConfig, removeItem, syncTransactions, type PlaidTxn } from './plaid';
import { importBankStatement } from './reconcile';
import { run } from './run';

const rows = async <T extends Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute<T>(q)) as T[];
const seal = (tenantId: string, itemId: string) => `bank-feed:${tenantId}:${itemId}`;

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

/** Plaid's amount is positive for money out; ours is positive for money in. */
export function feedAmountMinor(plaidAmount: number): number {
  return parseMajor((-plaidAmount).toFixed(2), 'USD').amount;
}

/** Plain words for the person; the code is kept in the log. */
function plainError(e: unknown): { status: 'login_required' | 'error'; message: string } {
  if (e instanceof PlaidError) {
    if (e.code === 'ITEM_LOGIN_REQUIRED' || e.code === 'PENDING_EXPIRATION' || e.code === 'ITEM_LOCKED') {
      return { status: 'login_required', message: 'The bank needs you to sign in again. Press Reconnect.' };
    }
    return { status: 'error', message: (e.display ?? `${e.code}: ${e.message}`).slice(0, 500) };
  }
  return { status: 'error', message: (e instanceof Error ? e.message : String(e)).slice(0, 500) };
}

/** A Plaid call whose failure reaches the person as a plain message. */
async function plaid<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof OrgError) throw e;
    throw new OrgError(plainError(e).message, 'invalid');
  }
}

export type BankFeedRow = {
  id: string; institution: string | null; status: 'active' | 'login_required' | 'error' | 'removed'; lastError: string | null; lastSyncedAt: string | null;
  accounts: { id: string; name: string; mask: string | null; type: string | null; subtype: string | null; bankAccountId: string | null; lines: number }[];
};

/** Live feeds, their accounts and which workspace bank account each one is. */
export function listBankFeeds(db: Db, tenantId: string): Promise<BankFeedRow[]> {
  return run(db, tenantId, (tx) => rows<BankFeedRow>(tx, sql`
    select f.id, f.institution_name as institution, f.status, f.last_error as "lastError", f.last_synced_at::text as "lastSyncedAt",
      coalesce((select json_agg(json_build_object('id', a.id, 'name', a.name, 'mask', a.mask, 'type', a.type, 'subtype', a.subtype, 'bankAccountId', a.bank_account_id,
        'lines', (select count(*) from platform.bank_feed_lines l where l.tenant_id = a.tenant_id and l.feed_account_id = a.id and l.removed_at is null)) order by a.name)
        from platform.bank_feed_accounts a where a.tenant_id = f.tenant_id and a.feed_id = f.id), '[]') as accounts
    from platform.bank_feeds f where f.removed_at is null order by f.created_at`));
}

/** The workspace's own bank accounts (trust, operating) a feed account can be tied to. */
export function feedTargets(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; kind: string; label: string }>(tx, sql`
    select b.id, k.kind, k.kind || ' · ' || b.institution || ' ····' || coalesce(b.account_number_last4, '') as label
    from platform.bank_accounts b join platform.books k on k.bank_account_id = b.id and k.tenant_id = b.tenant_id
    where k.status = 'active' order by k.kind desc`));
}

async function sealedToken(db: Db, tenantId: string, feedId: string) {
  return run(db, tenantId, async (tx) => {
    const [f] = await rows<{ item_id: string; sealed: string; cursor: string | null; status: string }>(tx, sql`
      select item_id, access_token_sealed as sealed, cursor, status from platform.bank_feeds where id = ${feedId} and removed_at is null`);
    if (!f) throw new OrgError('Bank connection not found.', 'not_found');
    return { ...f, token: decryptSecret(f.sealed, undefined, seal(tenantId, f.item_id)) };
  });
}

/** A token to open Plaid in the browser: a new connection, or (with feedId) a reconnect. */
export async function bankFeedLinkToken(db: Db, tenantId: string, actor: Actor, feedId?: string) {
  member(actor);
  if (!plaidConfig()) throw new OrgError('Bank connection is not set up on this server yet.', 'invalid');
  const accessToken = feedId ? (await sealedToken(db, tenantId, z.uuid().parse(feedId))).token : undefined;
  return (await plaid(createLinkToken(tenantId, { accessToken }))).link_token;
}

/** After the person finished in Plaid: keep the connection (token sealed) and its accounts. */
export async function connectBankFeed(db: Db, tenantId: string, actor: Actor, input: { publicToken: string; institution?: string | null }) {
  const by = member(actor);
  const publicToken = z.string().min(10).max(500).parse(input.publicToken);
  const { access_token, item_id } = await plaid(exchangePublicToken(publicToken));
  let accounts;
  try {
    accounts = await getAccounts(access_token);
  } catch (e) {
    await removeItem(access_token).catch(() => {});
    throw new OrgError(plainError(e).message, 'invalid');
  }
  const institution = (input.institution ?? accounts.item.institution_name ?? null)?.slice(0, 120) ?? null;
  const feedId = await run(db, tenantId, async (tx) => {
    const [f] = await rows<{ id: string }>(tx, sql`insert into platform.bank_feeds (tenant_id, provider, item_id, institution_name, access_token_sealed, created_by)
      values (${tenantId}, 'plaid', ${item_id}, ${institution}, ${encryptSecret(access_token, undefined, seal(tenantId, item_id))}, ${by}) returning id`);
    for (const a of accounts.accounts) {
      await tx.execute(sql`insert into platform.bank_feed_accounts (tenant_id, feed_id, provider_account_id, name, mask, type, subtype)
        values (${tenantId}, ${f!.id}, ${a.account_id}, ${(a.official_name || a.name).slice(0, 120)}, ${a.mask}, ${a.type}, ${a.subtype})`);
    }
    await audit(tx, tenantId, actor, { type: 'bank_feed', id: f!.id }, 'bank_feed.connected', { institution, accounts: accounts.accounts.length });
    return f!.id;
  });
  // Plaid may need a moment before history is ready; a first try now, the hourly job does the rest.
  await syncBankFeed(db, tenantId, feedId).catch(() => {});
  return feedId;
}

/** After a reconnect in Plaid's update mode: the same token works again. */
export function markBankFeedReconnected(db: Db, tenantId: string, actor: Actor, feedId: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    await tx.execute(sql`update platform.bank_feeds set status = 'active', last_error = null where id = ${z.uuid().parse(feedId)} and removed_at is null`);
    await audit(tx, tenantId, actor, { type: 'bank_feed', id: feedId }, 'bank_feed.reconnected');
  });
}

/** Say which workspace account (trust or operating) a bank account is, or that it is not used. */
export function assignFeedAccount(db: Db, tenantId: string, actor: Actor, feedAccountId: string, bankAccountId: string | null) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const id = z.uuid().parse(feedAccountId);
    const target = bankAccountId ? z.uuid().parse(bankAccountId) : null;
    if (target) {
      const [ok] = await rows(tx, sql`select 1 from platform.books where bank_account_id = ${target} and status = 'active'`);
      if (!ok) throw new OrgError('Pick the trust or operating account.', 'invalid');
      const [taken] = await rows(tx, sql`select 1 from platform.bank_feed_accounts where bank_account_id = ${target} and id <> ${id}`);
      if (taken) throw new OrgError('Another connected account is already that one. Set it to "Not used" first.', 'conflict');
    }
    const [r] = await rows<{ id: string }>(tx, sql`update platform.bank_feed_accounts set bank_account_id = ${target} where id = ${id} returning id`);
    if (!r) throw new OrgError('Account not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'bank_feed_account', id }, 'bank_feed.account_assigned', { bankAccountId: target });
    return target ? await matchFeedDepositsTx(tx, tenantId) : 0;
  });
}

/** Pull new, changed and removed transactions for one feed (or all live feeds), then run the deposit check. */
export async function syncBankFeed(db: Db, tenantId: string, feedId?: string): Promise<{ added: number; matched: number; failed: number }> {
  const feeds = feedId ? [feedId] : await run(db, tenantId, async (tx) =>
    (await rows<{ id: string }>(tx, sql`select id from platform.bank_feeds where status in ('active','error') and removed_at is null`)).map((r) => r.id));
  let added = 0;
  let matched = 0;
  let failed = 0;
  for (const id of feeds) {
    const f = await sealedToken(db, tenantId, id);
    let result: Awaited<ReturnType<typeof syncTransactions>>;
    try {
      result = await syncTransactions(f.token, f.cursor);
    } catch (e) {
      const p = plainError(e);
      await run(db, tenantId, (tx) => tx.execute(sql`update platform.bank_feeds set status = ${p.status}, last_error = ${p.message} where id = ${id}`));
      failed++;
      if (feedId) throw new OrgError(p.message, 'invalid');
      continue;
    }
    // Accounts opened after connecting appear in the lines; fetch their names once.
    const known = await run(db, tenantId, async (tx) => new Map((await rows<{ id: string; pid: string }>(tx, sql`
      select id, provider_account_id as pid from platform.bank_feed_accounts where feed_id = ${id}`)).map((r) => [r.pid, r.id])));
    const unknown = [...result.added, ...result.modified].some((t) => !known.has(t.account_id));
    const fresh = unknown ? (await getAccounts(f.token).catch(() => null))?.accounts ?? [] : [];
    const out = await run(db, tenantId, async (tx) => {
      for (const a of fresh) {
        if (known.has(a.account_id)) continue;
        const [r] = await rows<{ id: string }>(tx, sql`insert into platform.bank_feed_accounts (tenant_id, feed_id, provider_account_id, name, mask, type, subtype)
          values (${tenantId}, ${id}, ${a.account_id}, ${(a.official_name || a.name).slice(0, 120)}, ${a.mask}, ${a.type}, ${a.subtype})
          on conflict (tenant_id, feed_id, provider_account_id) do update set name = excluded.name returning id`);
        known.set(a.account_id, r!.id);
      }
      let n = 0;
      const upsert = async (t: PlaidTxn) => {
        const account = known.get(t.account_id);
        if (!account || (t.iso_currency_code && t.iso_currency_code !== 'USD')) return;
        const amount = feedAmountMinor(t.amount);
        if (amount === 0) return;
        const description = (t.merchant_name || t.name || '').slice(0, 300) || null;
        const [r] = await rows<{ inserted: boolean }>(tx, sql`insert into platform.bank_feed_lines (tenant_id, feed_account_id, provider_line_id, posted_on, amount_minor, description, pending)
          values (${tenantId}, ${account}, ${t.transaction_id}, ${t.date}, ${amount}, ${description}, ${t.pending})
          on conflict (tenant_id, feed_account_id, provider_line_id) do update set posted_on = excluded.posted_on, amount_minor = excluded.amount_minor,
            description = excluded.description, pending = excluded.pending, removed_at = null, updated_at = now()
          returning (xmax = 0) as inserted`);
        if (r?.inserted) n++;
      };
      for (const t of result.added) await upsert(t);
      for (const t of result.modified) await upsert(t);
      for (const t of result.removed) {
        await tx.execute(sql`update platform.bank_feed_lines set removed_at = now(), updated_at = now() where provider_line_id = ${t.transaction_id} and removed_at is null`);
      }
      await tx.execute(sql`update platform.bank_feeds set cursor = ${result.cursor}, status = 'active', last_error = null, last_synced_at = now() where id = ${id}`);
      return { n, m: await matchFeedDepositsTx(tx, tenantId) };
    });
    added += out.n;
    matched += out.m;
  }
  return { added, matched, failed };
}

/**
 * The deposit check from the bank's side. A posted deposit into the trust account marks payments
 * deposited when exactly one fits: the same amount, or all the undeposited payments received on one
 * day adding up to it. Received no more than 10 days before. Anything doubtful is left for a person.
 */
async function matchFeedDepositsTx(tx: Tx, tenantId: string): Promise<number> {
  const lines = await rows<{ id: string; posted_on: string; amount: string; description: string | null }>(tx, sql`
    select l.id, l.posted_on::text, l.amount_minor::text as amount, l.description from platform.bank_feed_lines l
    join platform.bank_feed_accounts a on a.id = l.feed_account_id and a.tenant_id = l.tenant_id
    join platform.books k on k.bank_account_id = a.bank_account_id and k.tenant_id = a.tenant_id and k.kind = 'trust'
    where l.amount_minor > 0 and not l.pending and l.removed_at is null and l.receipt_id is null
    order by l.posted_on, l.id`);
  if (!lines.length) return 0;
  const open = await rows<{ id: string; received: string; amount: string }>(tx, sql`
    select id, received_at::date::text as received, amount_minor::text as amount from property.receipts
    where deposited_on is null and status <> 'returned' and method in ('check','money_order','cashiers_check')
    order by received_at, id for update`);
  const used = new Set<string>();
  const done = new Set<string>();
  let n = 0;
  const within = (received: string, posted: string) => received <= posted && Date.parse(posted) - Date.parse(received) <= 10 * 86_400_000;
  type Open = (typeof open)[number];
  const plan: [typeof lines[number], Open[]][] = [];
  // Pass 1: a deposit with exactly one payment of the same amount.
  for (const l of lines) {
    const same = open.filter((r) => !used.has(r.id) && within(r.received, l.posted_on) && r.amount === l.amount);
    if (same.length !== 1) continue;
    plan.push([l, same]);
    used.add(same[0]!.id);
    done.add(l.id);
  }
  // Pass 2: several payments received on one day, paid in together. Only when exactly one combination fits.
  for (const l of lines) {
    if (done.has(l.id)) continue;
    const byDay = new Map<string, Open[]>();
    for (const r of open) if (!used.has(r.id) && within(r.received, l.posted_on)) byDay.set(r.received, [...(byDay.get(r.received) ?? []), r]);
    const found: Open[][] = [];
    for (const g of byDay.values()) {
      if (g.length < 2 || g.length > 12) continue;
      for (let mask = 1; mask < 1 << g.length && found.length < 2; mask++) {
        const pick = g.filter((_, i) => mask & (1 << i));
        if (pick.length > 1 && pick.reduce((s, r) => s + Number(r.amount), 0) === Number(l.amount)) found.push(pick);
      }
    }
    if (found.length !== 1) continue;
    plan.push([l, found[0]!]);
    found[0]!.forEach((r) => used.add(r.id));
  }
  for (const [l, chosen] of plan) {
    const ids = chosen.map((r) => r.id);
    await tx.execute(sql`update property.receipts set deposited_on = ${l.posted_on}::date, deposit_note = ${`Matched to the bank feed${l.description ? `: ${l.description}` : ''}`.slice(0, 500)}
      where id = any(string_to_array(${ids.join(',')}, ',')::uuid[]) and deposited_on is null`);
    await tx.execute(sql`update platform.bank_feed_lines set receipt_id = ${ids[0]} where id = ${l.id}`);
    await audit(tx, tenantId, { type: 'system' }, { type: 'workspace', id: tenantId }, 'receipt.deposited', { receiptIds: ids, depositedOn: l.posted_on, via: 'bank_feed' });
    ids.forEach((id) => used.add(id));
    n += ids.length;
  }
  return n;
}

/** The trust account's posted lines for a month, as the statement import reads them. */
export function feedStatementLines(db: Db, tenantId: string, period: string) {
  const p = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month.').parse(period);
  return run(db, tenantId, async (tx) => {
    const [linked] = await rows(tx, sql`select 1 from platform.bank_feed_accounts a join platform.books k on k.bank_account_id = a.bank_account_id and k.tenant_id = a.tenant_id and k.kind = 'trust'`);
    if (!linked) return null;
    const lines = await rows<{ posted_on: string; amount: string; description: string | null; pending: boolean }>(tx, sql`
      select l.posted_on::text, l.amount_minor::text as amount, l.description, l.pending from platform.bank_feed_lines l
      join platform.bank_feed_accounts a on a.id = l.feed_account_id and a.tenant_id = l.tenant_id
      join platform.books k on k.bank_account_id = a.bank_account_id and k.tenant_id = a.tenant_id and k.kind = 'trust'
      where l.removed_at is null and to_char(l.posted_on, 'YYYY-MM') = ${p} order by l.posted_on, l.id`);
    const posted = lines.filter((l) => !l.pending);
    return { lines: posted.length, pending: lines.length - posted.length, total: posted.reduce((s, l) => s + Number(l.amount), 0),
      csv: posted.map((l) => `${l.posted_on},${toMajorString(money(Number(l.amount), 'USD'))},${(l.description ?? '').replace(/[,\r\n]/g, ' ')}`).join('\n') };
  });
}

/** Month end from the feed: the month's posted lines go through the normal statement import and its checks. */
export async function importStatementFromFeed(db: Db, tenantId: string, actor: Actor, input: { period: string; opening: number; closing: number }) {
  const f = await feedStatementLines(db, tenantId, input.period);
  if (!f) throw new OrgError('Connect the bank and set which account is the trust account first.', 'invalid');
  if (!f.lines) throw new OrgError('The bank feed has no posted lines for that month yet. Sync, or import a statement file instead.', 'invalid');
  return importBankStatement(db, tenantId, actor, { period: input.period, opening: input.opening, closing: input.closing, csv: f.csv });
}

/** Stop the feed: removed at Plaid as well, so the bank access ends. Lines already in stay for the record. */
export async function disconnectBankFeed(db: Db, tenantId: string, actor: Actor, feedId: string) {
  member(actor);
  const f = await sealedToken(db, tenantId, z.uuid().parse(feedId));
  await removeItem(f.token).catch(() => {});
  return run(db, tenantId, async (tx) => {
    await tx.execute(sql`update platform.bank_feeds set status = 'removed', removed_at = now(), access_token_sealed = '', cursor = null where id = ${feedId}`);
    await tx.execute(sql`update platform.bank_feed_accounts set bank_account_id = null where feed_id = ${feedId}`);
    await audit(tx, tenantId, actor, { type: 'bank_feed', id: feedId }, 'bank_feed.disconnected');
  });
}
