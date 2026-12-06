import Link from 'next/link';
import { notFound } from 'next/navigation';
import { compareInspections } from '@rental/property/server';
import { Card, CardHeader, PageTitle, Pill } from '@/components/kit/core';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Page, Table } from '../../../ui';

export const metadata = { title: 'Move-in vs move-out' };
const LABEL: Record<string, string> = { new: 'New', good: 'Good', fair: 'Fair', poor: 'Poor', damaged: 'Damaged' };

export default async function ComparePage({ params }: { params: Promise<{ tenant: string; leaseId: string }> }) {
  const { tenant: slug, leaseId } = await params;
  const ctx = await pageContext(slug, 'property.view');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leaseId)) notFound();
  const c = await compareInspections(db, ctx.tenant.id, leaseId);
  const photos = (ids: string[] | undefined) => (ids ?? []).map((p, k) => <a key={p} href={`/${slug}/property/documents/${p}`} className="me-2 text-xs text-accent-text hover:underline">Photo {k + 1}</a>);

  return (
    <Page>
      <Link href={`/${slug}/property/move-out`} className="text-sm font-semibold text-accent-text hover:underline">← Move-out</Link>
      <PageTitle title="Move-in vs move-out" sub="Areas marked worse are where a deduction can be considered. Normal wear and tear is never deducted (Texas Property Code 92.104)." />
      <Card className="p-0" data-testid="comparison">
        <div className="p-5 pb-2"><CardHeader title={`Move-in ${c.moveIn ? c.moveIn.on : '(none)'} · Move-out ${c.moveOut ? c.moveOut.on : '(none)'}`} sub={!c.moveIn ? 'There is no move-in inspection for this lease: deductions will be harder to support.' : undefined} /></div>
        <Table head={['Area', 'At move-in', 'At move-out', '']}>
          {c.rows.map((r) => (
            <tr key={r.area} className={r.worse ? 'bg-danger/5' : undefined}>
              <td className="font-semibold">{r.area}</td>
              <td>{r.moveIn?.condition ? LABEL[r.moveIn.condition] : '-'}{r.moveIn?.note ? ` · ${r.moveIn.note}` : ''}<div>{photos(r.moveIn?.photoIds)}</div></td>
              <td>{r.moveOut?.condition ? LABEL[r.moveOut.condition] : '-'}{r.moveOut?.note ? ` · ${r.moveOut.note}` : ''}<div>{photos(r.moveOut?.photoIds)}</div></td>
              <td>{r.worse && <Pill tone="danger">Worse</Pill>}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </Page>
  );
}
