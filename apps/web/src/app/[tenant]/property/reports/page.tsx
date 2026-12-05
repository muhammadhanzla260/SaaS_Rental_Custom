import Link from 'next/link';
import { REPORTS } from '@rental/property/server';
import { Card, PageTitle } from '@/components/kit/core';
import { pageContext } from '@/server/guards';
import { Page } from '../ui';

export const metadata = { title: 'Reports' };

export default async function ReportsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  await pageContext(slug, 'property.view');
  const groups = [...new Set(REPORTS.map((r) => r.group))];
  return (
    <Page>
      <PageTitle title="Reports" sub="Open a report to see it here, then download it as a spreadsheet (CSV) or a PDF." />
      {groups.map((g) => (
        <section key={g} className="flex flex-col gap-3">
          <h2 className="text-sm font-bold uppercase tracking-wide text-fg-3">{g}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {REPORTS.filter((r) => r.group === g).map((r) => (
              <Link key={r.key} href={`/${slug}/property/reports/${r.key}`} data-testid={`report-${r.key}`}>
                <Card className="h-full p-4 transition hover:border-accent"><p className="font-semibold">{r.title}</p><p className="mt-1 text-sm text-fg-3">{r.description}</p></Card>
              </Link>
            ))}
          </div>
        </section>
      ))}
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-bold uppercase tracking-wide text-fg-3">Taxes</h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          <Link href={`/${slug}/property/reports/1099`} data-testid="report-1099">
            <Card className="h-full p-4 transition hover:border-accent"><p className="font-semibold">1099s</p><p className="mt-1 text-sm text-fg-3">1099-NEC for vendors and 1099-MISC (rents) for owners, with W-9 details and a file for your e-file service.</p></Card>
          </Link>
        </div>
      </section>
    </Page>
  );
}
