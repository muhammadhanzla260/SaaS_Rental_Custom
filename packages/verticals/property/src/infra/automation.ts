/**
 * The work nobody should have to remember, for one workspace: rent bills, reminders, late fees (when the
 * workspace chose that), deadlines and checklists that are ready to approve. Safe to run every hour:
 * each bill, fee and message has a key and is made once.
 */
import type { Db } from '../db';
import { P } from '../domain/settings';
import { ensureRecurringReviewsTx } from './compliance';
import { settingTx } from './config';
import { chargeLateFees, chargeMinimumFees } from './fees';
import { runPropertySchedule } from './leasing';
import { notifyApproversTx } from './notices';
import { listChecklists } from './onboarding';
import { remindOwnerAgreements } from './owner-agreements';
import { remindOwnerPayments } from './owner-pay-link';
import { watchPayments } from './payment-safety';
import { recordDeadlines } from './records';
import { run } from './run';
import { remindSigners } from './signing';
import { purgeUploadParts } from './upload-parts';

export async function runPropertyAutomation(db: Db, tenantId: string) {
  const system = { type: 'system' as const };
  const failed: string[] = [];
  // One part failing (a locked month, a bad row) never stops the others; the job is then tried again.
  const part = async (name: string, fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { failed.push(`${name}: ${(e as Error).message}`); }
  };
  await part('rent and reminders', () => runPropertySchedule(db, tenantId, (period) => chargeMinimumFees(db, tenantId, system, period)));
  await part('late fees', async () => {
    if (await run(db, tenantId, (tx) => settingTx(tx, P.lateFeeAuto))) await chargeLateFees(db, tenantId, system);
  });
  await part('payment watch', () => watchPayments(db, tenantId));
  await part('payment reminders', () => remindOwnerPayments(db, tenantId));
  await part('agreement reminders', () => remindOwnerAgreements(db, tenantId));
  await part('signing reminders', () => remindSigners(db, tenantId));
  await part('deadlines', () => recordDeadlines(db, tenantId));
  await part('upload parts', () => purgeUploadParts(db, tenantId));
  await part('reviews', () => run(db, tenantId, (tx) => ensureRecurringReviewsTx(tx, tenantId)));
  await part('checklists', async () => {
    const ready = (await listChecklists(db, tenantId, undefined, 0)).rows.filter((c) => c.ready);
    if (!ready.length) return;
    await run(db, tenantId, async (tx) => {
      for (const c of ready) await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `checklist-ready:${c.id}`, what: `${c.title} (every step is done)`, path: `/onboarding/${c.id}` });
    });
  });
  if (failed.length) throw new Error(failed.join('; '));
}
