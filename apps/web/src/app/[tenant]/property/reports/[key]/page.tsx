import Link from 'next/link';
import { notFound } from 'next/navigation';
import { REPORTS, runReport, type ReportColumn } from '@rental/property/server';
import { Card, Notice, PageTitle } from '@/components/kit/core';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Page, Table, today, usd } from '../../ui';

export const metadata = { title: 'Report' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ReportPage({ params, searchParams }: { params: Promise<{ tenant: string; key: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { tenant: slug, key } = await params;
  const q = await searchParams;
  const def = REPORTS.find((r) => r.key === key);
  if (!def) notFound();
  const ctx = await pageContext(slug, 'property.view');
  const td = today(ctx.tenant.timezone);
  const from = q.from && DATE.test(q.from) ? q.from : `${td.slice(0, 4)}-01-01`;
  const to = q.to && DATE.test(q.to) ? q.to : td;
  const days = q.days && /^\d{1,3}$/.test(q.days) ? Number(q.days) : 90;
  const params2 = def.params === 'range' ? { from, to } : def.params === 'days' ? { days } : {};
  const r = await runReport(db, ctx.tenant.id, key, params2).catch((e: Error) => e);
  const search = new URLSearchParams(Object.entries(params2).map(([k, v]) => [k, String(v)])).toString();
  const show = (c: ReportColumn, v: unknown) => (v === null || v === undefined || v === '' ? '' : c.kind === 'money' ? usd(Number(v)) : String(v));
  const base = `/${slug}/property/reports/${key}/export?${search}${search ? '&' : ''}`;

  return (
    <Page>
      <p className="text-sm"><Link href={`/${slug}/property/reports`} className="text-accent-text hover:underline">← All reports</Link></p>
      <PageTitle title={def.title} sub={r instanceof Error ? def.description : r.sub}
        actions={!(r instanceof Error) && (
          <div className="flex gap-2">
            <a href={`${base}format=csv`} className="rounded-lg border border-subtle px-3 py-2 text-sm font-semibold hover:bg-surface-2" data-testid="download-csv">Download CSV</a>
            <a href={`${base}format=pdf`} target="_blank" rel="noopener" className="rounded-lg border border-subtle px-3 py-2 text-sm font-semibold hover:bg-surface-2" data-testid="download-pdf">Download PDF</a>
          </div>
        )} />
      {def.params !== 'none' && (
        <form className="flex flex-wrap items-end gap-3" method="get">
          {def.params === 'range' && (<>
            <label className="flex flex-col gap-1 text-sm font-semibold">From<input type="date" name="from" defaultValue={from} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" /></label>
            <label className="flex flex-col gap-1 text-sm font-semibold">To<input type="date" name="to" defaultValue={to} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" /></label>
          </>)}
          {def.params === 'days' && <label className="flex flex-col gap-1 text-sm font-semibold">Within days<input type="number" name="days" min={1} max={730} defaultValue={days} className="w-28 rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" /></label>}
          <button type="submit" className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent">Show</button>
        </form>
      )}
      {r instanceof Error ? <Notice kind="warning">{r.message.includes('before the end') ? 'The start date must be before the end date.' : 'This report could not be made with those choices.'}</Notice> : (
        <Card className="p-0" data-testid="report-table">
          <Table head={r.columns.map((c) => c.label)}>
            {r.rows.length === 0 && <tr><td colSpan={r.columns.length} className="text-fg-3">Nothing to show.</td></tr>}
            {r.rows.map((row, i) => <tr key={i}>{r.columns.map((c) => <td key={c.key} className={c.kind === 'money' || c.kind === 'number' ? 'mono text-right' : ''}>{show(c, row[c.key])}</td>)}</tr>)}
            {r.totals && <tr className="font-bold">{r.columns.map((c) => <td key={c.key} className={c.kind === 'money' || c.kind === 'number' ? 'mono text-right' : ''}>{show(c, r.totals![c.key])}</td>)}</tr>}
          </Table>
          {r.notes?.map((n, i) => <p key={i} className="px-5 pb-3 text-xs text-fg-3">{n}</p>)}
        </Card>
      )}
    </Page>
  );
}
