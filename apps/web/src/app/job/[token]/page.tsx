import { notFound } from 'next/navigation';
import { jobForVendor, WO_CATEGORY_LABELS } from '@rental/property/server';
import { Card, CardHeader, PageTitle, Pill } from '@/components/kit/core';
import { db } from '@/server/db';
import { ActionForm } from '../../[tenant]/property/action-form';
import { Text, usd } from '../../[tenant]/property/ui';
import { vendorCompleteAction, vendorInvoiceAction, vendorPhotoAction, vendorScheduleAction } from './actions';

export const metadata = { title: 'Job', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** The vendor's view of one job, reached from the private link they were sent. No sign-in. */
export default async function JobPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const job = await jobForVendor(db, token);
  if (!job) notFound();
  const done = job.status === 'completed';
  const form = 'flex flex-col gap-3 [&>button]:self-start';
  return (
    <main id="main" className="mx-auto flex w-full max-w-[640px] flex-col gap-4 px-4 py-6">
      <PageTitle title={`${job.number}: ${job.title}`} sub={`For ${job.vendor}, from ${job.business}`} />
      <Card className="p-4" data-testid="job-details">
        <div className="flex flex-wrap gap-2">
          <Pill tone={done ? 'success' : job.status === 'scheduled' ? 'info' : 'warning'}>{done ? 'Done' : job.status === 'scheduled' ? `Scheduled ${job.scheduled_on}` : 'Not scheduled yet'}</Pill>
          {job.priority === 'emergency' && <Pill tone="danger">Emergency</Pill>}
          <Pill tone="neutral">{WO_CATEGORY_LABELS[job.category as keyof typeof WO_CATEGORY_LABELS]}</Pill>
        </div>
        <dl className="mt-3 grid gap-2 text-sm">
          <div><dt className="text-fg-3">Address</dt><dd className="font-semibold">{job.address}</dd></div>
          {job.description && <div><dt className="text-fg-3">Details</dt><dd className="whitespace-pre-line">{job.description}</dd></div>}
          {job.entry_note && <div><dt className="text-fg-3">Access</dt><dd>{job.entry_note}</dd></div>}
          {job.tenant && <div><dt className="text-fg-3">Tenant</dt><dd>{job.tenant}{job.tenant_phone ? ` · ${job.tenant_phone}` : ''}</dd></div>}
          <div><dt className="text-fg-3">Questions</dt><dd>{job.business}{job.business_phone ? ` · ${job.business_phone}` : ''}</dd></div>
        </dl>
      </Card>
      {!done && (
        <Card className="p-4">
          <CardHeader title="When are you going?" />
          <ActionForm action={vendorScheduleAction.bind(null, token)} submit="Save date" className={`mt-3 ${form}`} testId="vendor-schedule">
            <Text label="Date" name="scheduledOn" type="date" defaultValue={job.scheduled_on ?? undefined} />
          </ActionForm>
        </Card>
      )}
      <Card className="p-4">
        <CardHeader title="Photos" sub="Before and after photos help the owner see the work." />
        <ActionForm action={vendorPhotoAction.bind(null, token)} submit="Add photo" variant="secondary" reset className={`mt-3 ${form}`}>
          <input type="file" name="file" accept="image/*" capture="environment" required className="text-sm" />
        </ActionForm>
      </Card>
      {!done && (
        <Card className="p-4">
          <CardHeader title="Finished?" />
          <ActionForm action={vendorCompleteAction.bind(null, token)} submit="Mark job done" className={`mt-3 ${form}`} testId="vendor-complete">
            <Text label="What you did" name="note" required={false} />
          </ActionForm>
        </Card>
      )}
      <Card className="p-4">
        <CardHeader title="Send your invoice" />
        {job.bills.length > 0 && (
          <ul className="mt-2 text-sm">{job.bills.map((b, i) => <li key={i}>Invoice {b.invoice ?? ''} · {usd(b.amount)} · {b.status === 'paid' ? 'paid' : b.status === 'submitted' ? 'being checked' : 'approved for payment'}</li>)}</ul>
        )}
        <ActionForm action={vendorInvoiceAction.bind(null, token)} submit="Send invoice" reset className={`mt-3 ${form}`} testId="vendor-invoice">
          <Text label="Amount $" name="amount" inputMode="decimal" />
          <Text label="Invoice number" name="invoiceNumber" required={false} />
          <Text label="Note" name="note" required={false} />
          <label className="flex flex-col gap-1 text-sm font-semibold">Invoice (PDF or photo, optional)<input type="file" name="file" accept="application/pdf,image/*" className="text-sm font-normal" /></label>
        </ActionForm>
      </Card>
      <p className="text-center text-xs text-fg-3">This link is private to you. Do not share it.</p>
    </main>
  );
}
