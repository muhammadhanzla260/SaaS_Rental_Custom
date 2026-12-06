import { notFound } from 'next/navigation';
import { listOwnerStatements } from '@rental/property/server';
import { Card, PageTitle } from '@/components/kit/core';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Page, Table, usd } from '../../ui';

export const metadata = { title: 'Owner statement' };

export default async function StatementPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const [s] = await listOwnerStatements(db, ctx.tenant.id, id);
  if (!s) notFound();
  const summary: [string, string][] = [
    ['Balance brought forward', s.beginning], ['Rent received', s.receipts], ['Management fees', `-${s.fees}`], ['Paid to you', `-${s.payouts}`],
    ['Other changes', s.other], ['Balance held for you', s.ending],
  ];
  return (
    <Page>
      <PageTitle title={`Owner statement ${s.period}`} sub={`${s.owner} · issued by ${ctx.tenant.name}.`}
        actions={<a href={`/${slug}/property/month-end/statement/${id}`} target="_blank" rel="noopener" className="rounded-lg border border-subtle px-3 py-2 text-sm font-semibold hover:bg-surface-2" data-testid="statement-pdf">Download PDF</a>} />
      <Card className="p-0">
        <Table head={['Summary', 'Amount']}>
          {summary.map(([label, n]) => <tr key={label}><td>{label}</td><td className="mono">{usd(Number(n))}</td></tr>)}
        </Table>
      </Card>
      <Card className="p-0">
        <Table head={['Date', 'Property', 'What', 'Amount']}>
          {s.lines.map((l, i) => <tr key={i}><td>{l.date}</td><td>{l.property}</td><td>{l.what}</td><td className="mono">{usd(l.amount)}</td></tr>)}
        </Table>
      </Card>
    </Page>
  );
}
