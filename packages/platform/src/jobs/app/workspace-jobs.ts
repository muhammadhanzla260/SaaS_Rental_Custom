/**
 * One job per workspace (plan section 12, finding W11). Instead of one job looping over every
 * workspace, each workspace has its own schedule row; the worker claims the due rows and runs each
 * workspace's job on its own, so one slow workspace delays only itself. A failing workspace backs off
 * without holding up the others.
 */
import { sql } from 'drizzle-orm';
import type { AnyDb as Db } from '@rental/platform-db';

export type DueJob = { tenantId: string; job: string; everySeconds: number; failures: number };

/** Make sure a workspace has a schedule row for a job (idempotent; keeps an existing schedule). */
export async function ensureWorkspaceJob(owner: Db, tenantId: string, job: string, everySeconds: number): Promise<void> {
  await owner.execute(sql`insert into workspace_jobs (tenant_id, job, every_seconds) values (${tenantId}, ${job}, ${everySeconds})
    on conflict (tenant_id, job) do update set every_seconds = excluded.every_seconds`);
}

/** Give every live workspace a schedule row for `job` (run nightly or at deploy). */
export async function ensureJobForLiveWorkspaces(owner: Db, job: string, everySeconds: number): Promise<number> {
  const rows = await owner.execute(sql`insert into workspace_jobs (tenant_id, job, every_seconds)
    select id, ${job}, ${everySeconds} from tenants where status in ('active','trial','past_due')
    on conflict (tenant_id, job) do nothing returning tenant_id`);
  return (rows as unknown as unknown[]).length;
}

/**
 * Claim due jobs: moves each claimed row's next run forward first (so a crash never runs it twice in a
 * row) and returns them. SKIP LOCKED lets several workers share the work.
 * Only workspaces that are open (trial, active, past due) run: a suspended or closed workspace charges,
 * bills and syncs nothing (QA QM-PC2-01). Its rows stay due and are left alone, so after it is reactivated
 * each job runs once and its schedule carries on from there.
 */
export async function claimDueJobs(owner: Db, opts: { limit?: number; job?: string; now?: Date } = {}): Promise<DueJob[]> {
  // The database clock, unless a caller (tests) fixes the time: rows are stamped with the database's now().
  const now = opts.now ? sql`${opts.now.toISOString()}::timestamptz` : sql`now()`;
  const rows = (await owner.execute(sql`
    with due as (
      select tenant_id, job from workspace_jobs
      where not paused and next_run_at <= ${now} ${opts.job ? sql`and job = ${opts.job}` : sql``}
        and exists (select 1 from tenants t where t.id = workspace_jobs.tenant_id and t.status in ('trial', 'active', 'past_due'))
      order by next_run_at limit ${opts.limit ?? 100} for update skip locked
    )
    update workspace_jobs w set last_started_at = ${now}, next_run_at = ${now} + make_interval(secs => w.every_seconds)
    from due where w.tenant_id = due.tenant_id and w.job = due.job
    returning w.tenant_id, w.job, w.every_seconds, w.failures`)) as unknown as { tenant_id: string; job: string; every_seconds: number; failures: number }[];
  return rows.map((r) => ({ tenantId: r.tenant_id, job: r.job, everySeconds: r.every_seconds, failures: r.failures }));
}

/** Record the outcome. A failure backs off (2^failures minutes, at most 6 hours) for that workspace only. */
export async function finishJob(owner: Db, j: Pick<DueJob, 'tenantId' | 'job'>, error?: string): Promise<void> {
  if (!error) {
    await owner.execute(sql`update workspace_jobs set last_finished_at = now(), last_error = null, failures = 0 where tenant_id = ${j.tenantId} and job = ${j.job}`);
    return;
  }
  await owner.execute(sql`update workspace_jobs set last_finished_at = now(), last_error = ${error.slice(0, 1000)}, failures = failures + 1,
      next_run_at = greatest(next_run_at, now() + make_interval(mins => least(360, power(2, least(failures, 9))::int)))
    where tenant_id = ${j.tenantId} and job = ${j.job}`);
}

/** Run every due job with the given handlers, one workspace at a time; errors stay with their workspace. */
export async function runDueJobs(
  owner: Db,
  handlers: Record<string, (tenantId: string) => Promise<void>>,
  opts: { limit?: number; now?: Date; log?: (msg: string) => void } = {},
): Promise<{ ran: number; failed: number }> {
  const due = await claimDueJobs(owner, opts);
  let failed = 0;
  for (const j of due) {
    const h = handlers[j.job];
    if (!h) {
      await finishJob(owner, j, `No handler for job ${j.job}`);
      failed++;
      continue;
    }
    try {
      await h(j.tenantId);
      await finishJob(owner, j);
    } catch (e) {
      failed++;
      const msg = (e as Error).message;
      opts.log?.(`${j.job} for ${j.tenantId} failed: ${msg}`);
      await finishJob(owner, j, msg);
    }
  }
  return { ran: due.length, failed };
}
