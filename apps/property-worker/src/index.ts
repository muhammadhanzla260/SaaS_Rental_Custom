/**
 * Property background worker (docs/three-apps/plan.md S2-04). Jobs live in Postgres via graphile-worker.
 *
 *   send_messages          every minute: the emails and texts that are due, each once
 *   workspace_jobs         every minute: each workspace's own due jobs (one workspace never delays another):
 *                            property_daily    hourly: rent bills, reminders, deadlines, late fees if chosen
 *                            property_autopay  hourly: tenants' autopay on the day they picked
 *                            property_repairs  every 10 min: jobs nobody picked up in time
 *                            property_bank     every 6 hours: new lines from connected banks
 *                            property_test_bank  every minute, test servers only: the pretend bank confirms owners' payments
 *                            property_stripe_check  every 10 min (every minute on test servers): ask Stripe about open payments
 *   ensure_workspace_jobs  nightly and at start: schedule rows for every live workspace
 *   ensure_partitions      nightly: next month's audit log partition
 *
 * Two connections: the owner (scans across workspaces) and the restricted app role (one workspace at a
 * time, row-level security on, exactly like the web app). `--once` runs everything once and stops.
 */
import './env';
import { run, type Task } from 'graphile-worker';
import { sendMail, sendSms } from '@rental/messaging/transport';
import { ensureJobForLiveWorkspaces, relayOutbox, runDueJobs } from '@rental/platform';
import { createDb } from '@rental/platform-db';
import { assertApp, requireEnv } from '@rental/platform-db/env';
import * as schema from '@rental/platform-db/schema';
import { checkStripePayments, checkStripeTakebacks, finishRefunds, dispatchPropertyMessages, escalateRepairs, runAutopay, runPropertyAutomation, settleTestApplicationPayments, settleTestOwnerPayments, syncBankFeed, testProcessorAllowed } from '@rental/property/server';

assertApp('property');
const connectionString = requireEnv('DATABASE_URL_OWNER');
const owner = createDb(connectionString, schema, { max: 3 });
const app = createDb(requireEnv('DATABASE_URL'), schema, { max: 5 });

// The right settings on the wrong database is the mistake that costs most: look before doing anything.
const [here] = await owner.client`select to_regclass('property.leases') is not null as ok`;
if (!here?.ok) throw new Error('DATABASE_URL_OWNER is not the property database: refusing to start.');

/** Seconds between runs, per workspace. */
const JOBS: Record<string, number> = { property_daily: 3600, property_autopay: 3600, property_repairs: 600, property_bank: 21_600, property_test_bank: 60, property_stripe_check: testProcessorAllowed() ? 60 : 600 };
const handlers: Record<string, (tenantId: string) => Promise<void>> = {
  property_daily: (t) => runPropertyAutomation(app.db, t),
  property_autopay: async (t) => { await runAutopay(app.db, t); },
  property_repairs: async (t) => { await escalateRepairs(app.db, t); },
  property_test_bank: async (t) => { await settleTestOwnerPayments(app.db, t); await settleTestApplicationPayments(app.db, t); },
  property_stripe_check: async (t) => {
    const r = await checkStripePayments(app.db, t);
    await finishRefunds(app.db, t);
    const back = await checkStripeTakebacks(app.db, t);
    if (r.failed || back.failed) throw new Error(`${r.failed} of ${r.asked} Stripe payment(s) and ${back.failed} of ${back.asked} refund(s) or chargeback(s) could not be checked`);
  },
  property_bank: async (t) => {
    const r = await syncBankFeed(app.db, t);
    if (r.failed) throw new Error(`${r.failed} bank connection(s) could not be read`);
  },
};

const tasks: Record<string, Task> = {
  send_messages: async (_p, { logger }) => {
    const tally = await dispatchPropertyMessages(owner.db, app.db, { mail: sendMail, sms: sendSms });
    if (Object.keys(tally).length) logger.info(`messages: ${Object.entries(tally).map(([k, n]) => `${n} ${k}`).join(', ')}`);
  },
  workspace_jobs: async (_p, { logger }) => {
    const r = await runDueJobs(owner.db, handlers, { limit: 200, log: (m) => logger.error(m) });
    if (r.ran) logger.info(`workspace jobs: ${r.ran} ran, ${r.failed} failed`);
  },
  relay_outbox: async (_p, { logger }) => {
    const r = await relayOutbox(owner.db, app.db, { limit: 500 });
    if (r.failed) logger.warn(`outbox: ${r.failed} to retry`);
  },
  ensure_workspace_jobs: async (_p, { logger }) => {
    for (const [job, every] of Object.entries(JOBS)) {
      if (job === 'property_test_bank' && !testProcessorAllowed()) continue;
      const added = await ensureJobForLiveWorkspaces(owner.db, job, every);
      if (added) logger.info(`scheduled ${job} for ${added} workspace(s)`);
    }
  },
  ensure_partitions: async (_p, { withPgClient }) => {
    await withPgClient((pg) => pg.query(`select app_ensure_audit_partition((date_trunc('month', now()) + interval '1 month')::date)`));
  },
};

// Times are UTC. Fields: minute hour day month weekday task
const crontab = ['* * * * * send_messages', '* * * * * workspace_jobs', '* * * * * relay_outbox', '30 2 * * * ensure_workspace_jobs', '15 3 * * * ensure_partitions'].join('\n');
const once = process.argv.includes('--once');
const runner = await run({ connectionString, concurrency: once ? 1 : 3, pollInterval: 2000, taskList: tasks, crontab: once ? '' : crontab });

if (once) {
  // One at a time and in this order, so the messages the jobs make are sent in the same run.
  // Listening starts before the first job: a quick job can finish before addJob returns.
  const finished = new Set<string>();
  runner.events.on('job:complete', (e) => finished.add(String(e.job.id)));
  for (const name of ['ensure_partitions', 'ensure_workspace_jobs', 'workspace_jobs', 'relay_outbox', 'send_messages']) {
    const job = await runner.addJob(name, {}, { maxAttempts: 1 });
    const giveUp = Date.now() + 300_000;
    while (!finished.has(String(job.id)) && Date.now() < giveUp) await new Promise((r) => setTimeout(r, 50));
  }
  await runner.stop();
  await owner.client.end();
  await app.client.end();
  console.log('Worker run finished.');
} else {
  await runner.addJob('ensure_workspace_jobs', {}, { jobKey: 'ensure_workspace_jobs:start' });
  await runner.promise;
}
