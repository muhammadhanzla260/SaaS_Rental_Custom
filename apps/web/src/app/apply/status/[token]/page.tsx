import { notFound } from 'next/navigation';
import { applicationByToken } from '@rental/property/server';
import { Card, Notice, PageTitle, Pill } from '@/components/kit/core';
import { db } from '@/server/db';
import { usd } from '../../../[tenant]/property/ui';

export const metadata = { title: 'Your application', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const TONE: Record<string, 'info' | 'success' | 'danger' | 'neutral' | 'warning'> = {
  submitted: 'info', screening: 'warning', approved: 'success', leased: 'success', denied: 'danger', withdrawn: 'neutral',
};

/** The applicant's private status page. */
export default async function ApplicationStatusPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ new?: string }> }) {
  const [{ token }, { new: fresh }] = await Promise.all([params, searchParams]);
  const a = await applicationByToken(db, token);
  if (!a) notFound();
  return (
    <main id="main" className="mx-auto flex w-full max-w-[600px] flex-col gap-4 px-4 py-8">
      <PageTitle title={`Application ${a.number}`} sub={`${a.headline} · ${a.business}`} />
      {fresh && <Notice kind="success">Thank you. Your application is in. We emailed you this page&apos;s link; keep it to check how it is going.</Notice>}
      <Card className="flex flex-col gap-3 p-5" data-testid="application-status">
        <div><Pill tone={TONE[a.status] ?? 'neutral'}>{a.statusText}</Pill></div>
        <dl className="grid gap-2 text-sm">
          <div><dt className="text-fg-3">Sent</dt><dd>{a.submitted}</dd></div>
          {Number(a.fee) > 0 && (
            <div><dt className="text-fg-3">Application fee</dt>
              <dd>{usd(Number(a.fee))}: {a.fee_status === 'paid' ? 'paid' : a.fee_status === 'waived' ? 'waived' : `not paid yet. ${a.business} will tell you how to pay.`}</dd></div>
          )}
          <div><dt className="text-fg-3">Questions</dt><dd>{a.business}{a.phone ? ` · ${a.phone}` : ''}</dd></div>
        </dl>
      </Card>
      <p className="text-center text-xs text-fg-3">This link is private to you. Do not share it.</p>
    </main>
  );
}
