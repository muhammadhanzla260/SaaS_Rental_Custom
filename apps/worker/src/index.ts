/**
 * Background worker (runs on Railway). Jobs live in Postgres via graphile-worker.
 *
 *   dispatch_due      every minute: send queued emails/texts that are due (exactly once) and
 *                     charge saved cards for balances due today
 *   daily_digest      every 15 min: tomorrow's events to the office at each workspace's digest time
 *   weekly_reports    every 15 min: on Mondays from 8:00 AM (workspace time), the reports set to Email weekly
 *   workspace_jobs    every minute: each workspace's own due jobs (one workspace never delays another);
 *                     reconcile_payments (every 15 min per workspace) runs here
 *   relay_outbox      every minute: domain events from the transactional outbox to their subscribers
 *   ensure_workspace_jobs nightly (and at start): schedule rows for every live workspace
 *   ensure_partitions nightly: next month's audit_log partition
 *   housekeeping      nightly: coach GPS history past its retention, closed workspaces past their grace
 *
 * Two connections: the owner (cross-workspace scans, SKIP LOCKED claims) and the
 * restricted app role (everything that reads or writes one workspace's data, with
 * row-level security on, exactly like the web app).
 */
import { config } from 'dotenv';
import { run, type Task } from 'graphile-worker';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { parsePreferences, resolveMessaging, utcToWallTime } from '@rental/core';
import {
  createDb, enqueueMessage, ensureJobForLiveWorkspaces, purgeClosedWorkspaces, purgeOldGpsPings, queueWeeklyReports, relayOutbox, runDueJobs, tomorrowsEvents, verifyWorkspaceBooks, withTenant,
} from '@rental/db';
import { dispatchDue } from '@rental/messaging';
import { balanceCharger, expireLapsedHolds, reconcileStripe, syncQuickBooks } from '@rental/payments';
import { carsEnabled, expireStaleHolds, registerCarMessages } from '@rental/cars/server';
import { chargeMinimumFees, escalateRepairs, plaidReady, recordDeadlines, runAutopay, runPropertySchedule, syncBankFeed } from '@rental/property/server';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

// Outbox subscribers: car booking emails (confirmed, receipt, cancelled).
registerCarMessages();

const connectionString = process.env.DATABASE_URL_OWNER;
if (!connectionString) throw new Error('DATABASE_URL_OWNER is not set. Copy .env.example to .env.');
const owner = createDb(connectionString, { max: 3 });
const app = createDb(process.env.DATABASE_URL!, { max: 5 });
/** Event-day balance charge: the saved card is charged when its charge_balance message comes due. */
const hooks = { chargeBalance: balanceCharger(app.db) };

/** Jobs that run per workspace (seconds between runs). */
const WORKSPACE_JOBS: Record<string, number> = { reconcile_payments: 900, cars_expire_holds: 60, sync_accounting: 600, verify_ledger: 86_400, property_daily: 3_600, property_repairs: 600 };

const workspaceJobHandlers: Record<string, (tenantId: string) => Promise<void>> = {
  /** Client money: balances must equal the journal lines. A difference fails the job, which logs an error. */
  verify_ledger: async (tenantId) => {
    const problems = await verifyWorkspaceBooks(app.db, tenantId);
    if (problems) throw new Error(`Ledger check found ${problems} problem(s); see platform.ledger_exceptions`);
  },

  /** Property management: rent bills that are due (safe to repeat hourly), and the automatic minimum fee if turned on. */
  property_daily: async (tenantId) => {
    await runPropertySchedule(app.db, tenantId, (period) => chargeMinimumFees(app.db, tenantId, { type: 'system' }, period));
    // Autopay after rent is billed, so this month's rent is included.
    const taken = await runAutopay(app.db, tenantId);
    if (taken) console.log(`[property] ${tenantId}: ${taken} autopay payment(s) sent`);
    // Bank feeds: new transactions, then the deposit check. A failing bank is marked on the feed, not here.
    if (plaidReady()) {
      const feed = await syncBankFeed(app.db, tenantId);
      if (feed.added || feed.matched) console.log(`[property] ${tenantId}: ${feed.added} bank line(s), ${feed.matched} payment(s) marked deposited`);
    }
    // Licenses expiring, complaints and application decisions past due (each alert goes once).
    await recordDeadlines(app.db, tenantId);
  },

  /** Repairs nobody acknowledged in time, owners and vendors who did not answer (every 10 minutes: emergencies are due within the hour). */
  property_repairs: async (tenantId) => {
    const alerts = await escalateRepairs(app.db, tenantId);
    if (alerts) console.log(`[property] ${tenantId}: ${alerts} repair alert(s)`);
  },

  /** Car holds that were never confirmed give their car back (only workspaces running car rental). */
  cars_expire_holds: async (tenantId) => {
    if (!(await carsEnabled(app.db, tenantId)).enabled) return;
    // Unconfirmed holds in batches of 50, so one busy workspace never holds a long transaction (QA AC-13).
    for (let i = 0; i < 40; i++) if ((await expireStaleHolds(app.db, tenantId)) < 50) break;
    // Deposits held on a card that the bank has let lapse (QA JG-11).
    await expireLapsedHolds(app.db, tenantId, { verticals: 'cars' });
  },

  /**
   * Card payments Stripe took that the app never recorded (a closed tab, a lost connection), refunds made
   * in the Stripe dashboard and new disputes. Workspaces without Stripe return at once.
   */
  sync_accounting: async (tenantId) => {
    const r = await syncQuickBooks(app.db, tenantId);
    if (r.sent || r.failed) console.log(`[quickbooks] ${tenantId}: ${r.message}`);
  },
  reconcile_payments: async (tenantId) => {
    const [t] = await owner.db.execute<{ live: boolean }>(
      sql`select t.status in ('active','trial','past_due') and exists (select 1 from payment_accounts a where a.tenant_id = t.id and a.provider = 'stripe' and a.secret_enc is not null) as live
          from tenants t where t.id = ${tenantId}`,
    );
    if (!t?.live) return;
    const r = await reconcileStripe(app.db, tenantId);
    if (r.errors.length) throw new Error(r.errors.join('; ').slice(0, 500));
  },
};

const tasks: Record<string, Task> = {
  /** Creates next month's audit_log partition before it is needed. */
  ensure_partitions: async (_payload, { withPgClient, logger }) => {
    await withPgClient(async (pg) => {
      const { rows } = await pg.query<{ part: string }>(
        `select app_ensure_audit_partition((date_trunc('month', now()) + interval '1 month')::date) as part`,
      );
      logger.info(`audit partition ready: ${rows[0]?.part}`);
    });
  },

  /** Privacy and the closed-workspace promise: GPS points are kept only as long as promised, closed workspaces go after 30 days. */
  housekeeping: async (_payload, { logger }) => {
    const pings = await purgeOldGpsPings(owner.db);
    const purged = await purgeClosedWorkspaces(owner.db);
    logger.info(`housekeeping: ${pings} GPS points removed${purged.length ? `, closed workspaces deleted: ${purged.join(', ')}` : ''}`);
  },

  dispatch_due: async (_payload, { logger }) => {
    // Loop until the backlog is empty (20 per claim), so a burst at 09:00 clears in one run.
    for (let i = 0; i < 25; i++) {
      const results = await dispatchDue(owner.db, app.db, hooks);
      for (const r of results) logger.info(`message ${r.id} (${r.tenantId}): ${r.result}`);
      if (results.length < 20) break;
    }
  },

  /** At each live workspace's digest time (its own time zone): tomorrow's events to the office. */
  daily_digest: async (_payload, { logger }) => {
    const tenants = await owner.db.execute<{ id: string; timezone: string; settings: unknown; email: string | null }>(
      sql`select id, timezone, settings, email from tenants where status in ('active','trial','past_due')`,
    );
    for (const t of tenants) {
      const m = resolveMessaging(parsePreferences(t.settings).messaging);
      if (!m.live || !m.internal.daily_digest) continue;
      const { date, time } = utcToWallTime(new Date(), t.timezone);
      if (time < m.digestTime) continue;
      const { date: tomorrow, events } = await tomorrowsEvents(app.db, t.id, t.timezone);
      const lines = events.length
        ? events
            .map((e) => `• ${new Date(e.starts).toLocaleTimeString('en-US', { timeZone: t.timezone, hour: 'numeric', minute: '2-digit' })} · ${e.number} · ${e.name} · ${e.items ?? ''}${e.city ? ` · ${e.city}` : ''}`)
            .join('\n')
        : 'No events tomorrow.';
      const to = m.alertsTo[0] ?? t.email;
      const row = await withTenant(app.db, t.id, (tx) =>
        enqueueMessage(tx, t.id, {
          key: `digest:${date}`, type: 'daily_digest', channel: 'email', audience: 'office', toAddress: to, toName: 'Office',
          meta: { reason: `Events for ${tomorrow}:\n\n${lines}`, cc: m.alertsTo.slice(1) }, skip: to ? null : 'No alerts email set',
        }),
      );
      if (row) logger.info(`digest queued for ${t.id} (${events.length} events)`);
    }
  },

  /** Monday 8:00 AM in each live workspace's time zone: every report set to Email weekly, in one email. */
  weekly_reports: async (_payload, { logger }) => {
    const tenants = await owner.db.execute<{ id: string; slug: string; currency: string; timezone: string; settings: unknown }>(
      sql`select t.id, t.slug, t.currency, t.timezone, t.settings from tenants t
          where t.status in ('active','trial','past_due') and exists (select 1 from report_schedules s where s.tenant_id = t.id)`,
    );
    const base = (process.env.APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/$/, '');
    for (const t of tenants) {
      if (!resolveMessaging(parsePreferences(t.settings).messaging).live) continue;
      const { date, time } = utcToWallTime(new Date(), t.timezone);
      if (new Date(`${date}T12:00:00Z`).getUTCDay() !== 1 || time < '08:00') continue;
      const row = await queueWeeklyReports(app.db, t, date, base);
      if (row) logger.info(`weekly reports queued for ${t.id}`);
    }
  },

  /** Each workspace's due jobs, one workspace at a time; a failure backs off for that workspace only. */
  workspace_jobs: async (_payload, { logger }) => {
    const r = await runDueJobs(owner.db, workspaceJobHandlers, { limit: 200, log: (m) => logger.error(m) });
    if (r.ran) logger.info(`workspace jobs: ${r.ran} ran, ${r.failed} failed`);
  },

  /** Domain events written by commands (same transaction) go to their subscribers, each at most once. */
  relay_outbox: async (_payload, { logger }) => {
    for (let i = 0; i < 20; i++) {
      const r = await relayOutbox(owner.db, app.db, { limit: 100 });
      if (r.published || r.failed) logger.info(`outbox: ${r.published} published, ${r.failed} to retry`);
      if (r.published + r.failed < 100) break;
    }
  },

  /** Every live workspace gets its schedule rows (new workspaces join within a day, or at worker start). */
  ensure_workspace_jobs: async (_payload, { logger }) => {
    for (const [job, every] of Object.entries(WORKSPACE_JOBS)) {
      const added = await ensureJobForLiveWorkspaces(owner.db, job, every);
      if (added) logger.info(`scheduled ${job} for ${added} workspace(s)`);
    }
  },
};

// Times are UTC. Fields: minute hour day month weekday task
const crontab = ['* * * * * dispatch_due', '*/15 * * * * daily_digest', '*/15 * * * * weekly_reports', '15 3 * * * ensure_partitions', '45 3 * * * housekeeping', '* * * * * workspace_jobs', '* * * * * relay_outbox', '30 2 * * * ensure_workspace_jobs'].join('\n');

const once = process.argv.includes('--once');
const runner = await run({
  connectionString,
  concurrency: 3,
  noHandleSignals: false,
  pollInterval: 2000,
  taskList: tasks,
  crontab: once ? '' : crontab,
});

if (once) {
  await runner.addJob('dispatch_due', {});
  await runner.addJob('ensure_partitions', {});
  await runner.addJob('ensure_workspace_jobs', {});
  await runner.addJob('relay_outbox', {});
  await new Promise((r) => setTimeout(r, 6000));
  await runner.stop();
  await owner.client.end();
  await app.client.end();
  console.log('Worker smoke test finished.');
} else {
  await runner.addJob('ensure_workspace_jobs', {}, { jobKey: 'ensure_workspace_jobs:start' });
  await runner.promise;
}
