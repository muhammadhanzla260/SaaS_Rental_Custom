import { notFound } from 'next/navigation';
import { Phone } from 'lucide-react';
import { jobForVendor, WO_CATEGORY_LABELS } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@rental/ui';
import { db } from '@/server/db';
import { ActionForm } from '../../[tenant]/action-form';
import { Text, usd, dollars } from '../../[tenant]/ui';
import { FilePick } from '../../[tenant]/file-pick';
import { PhotoGrid } from '../../[tenant]/repair-view';
import {
  vendorAcceptAction, vendorArrivedAction, vendorCompleteAction, vendorDeclineAction, vendorEstimateAction, vendorInvoiceAction, vendorPhotoAction, vendorScheduleAction,
} from './actions';

export const metadata = { title: 'Job', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** Digits for a tel: link, keeping a leading +. */
const telHref = (phone: string) => `tel:${phone.replace(/(?!^\+)[^\d]/g, '')}`;

/**
 * The vendor's view of one job, reached from the private link they were sent. No sign-in. Built for a
 * phone (QA DR-20): every field has a label, every control is at least 44px tall, and the office is
 * one tap away.
 */
export default async function JobPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const job = await jobForVendor(db, token);
  if (!job) notFound();
  const done = job.status === 'completed';
  const declined = job.vendor_response === 'declined';
  const answered = job.vendor_response !== null;
  const form = 'flex flex-col gap-3 [&>button]:w-full sm:[&>button]:w-auto sm:[&>button]:self-start [&_input]:h-12 [&_input]:text-base [&_label]:w-full [&>div]:w-full';
  return (
    <main id="main" className="mx-auto flex w-full max-w-[640px] flex-col gap-4 px-4 py-6">
      <PageTitle title={`${job.number}: ${job.title}`} sub={`For ${job.vendor}, from ${job.business}`} />

      {job.business_phone && (
        <a href={telHref(job.business_phone)} className="flex min-h-12 items-center justify-center gap-2 rounded-lg border border-subtle bg-surface px-4 text-base font-semibold text-accent-text hover:bg-surface-2" data-testid="call-office">
          <Phone className="size-5" aria-hidden="true" /> Call {job.business} · {job.business_phone}
        </a>
      )}

      <Card className="p-4" data-testid="job-details">
        <div className="flex flex-wrap gap-2">
          <Pill tone={done ? 'success' : declined ? 'neutral' : job.status === 'scheduled' ? 'info' : 'warning'}>
            {done ? 'Done' : declined ? 'You turned this down' : job.status === 'scheduled' ? `Scheduled ${job.scheduled_on}` : 'Not scheduled yet'}
          </Pill>
          {job.priority === 'emergency' && <Pill tone="danger">Emergency</Pill>}
          <Pill tone="neutral">{WO_CATEGORY_LABELS[job.category as keyof typeof WO_CATEGORY_LABELS]}</Pill>
        </div>
        <dl className="mt-3 grid gap-2 text-sm">
          <div><dt className="text-fg-3">Address</dt><dd className="font-semibold">{job.address}</dd></div>
          {job.description && <div><dt className="text-fg-3">Details</dt><dd className="whitespace-pre-line">{job.description}</dd></div>}
          {job.entry_note && <div><dt className="text-fg-3">Access</dt><dd>{job.entry_note}</dd></div>}
          {job.tenant && (
            <div><dt className="text-fg-3">Tenant</dt><dd>{job.tenant}{job.tenant_phone && <> · <a className="font-semibold text-accent-text underline" href={telHref(job.tenant_phone)}>{job.tenant_phone}</a></>}</dd></div>
          )}
          <div><dt className="text-fg-3">Questions</dt><dd>{job.business}{job.business_phone && <> · <a className="font-semibold text-accent-text underline" href={telHref(job.business_phone)}>{job.business_phone}</a></>}</dd></div>
        </dl>
      </Card>

      {!declined && job.photos.length > 0 && (
        <Card className="flex flex-col gap-3 p-4" data-testid="job-photos">
          <CardHeader title="Photos of the job" sub="Tap one to see it full size." />
          <PhotoGrid photos={job.photos} href={(id) => `/job/${token}/photos/${id}`} label="Photos of the job" />
        </Card>
      )}

      {!done && !declined && job.work !== 'go' && (
        <div data-testid="work-state"><Notice>{job.work === 'quote' ? <><strong>Price first.</strong> Send your estimate below. Please do not start the work until {job.business} tells you to go ahead.</>
          : job.work === 'waiting' ? <><strong>Please wait.</strong> The cost is being approved. We will tell you when to go ahead.</> : <><strong>Please do not start.</strong> The cost was not approved. {job.business} will contact you.</>}</Notice></div>
      )}

      {declined && (
        <Notice kind="info">You turned this job down{job.vendor_decline_reason ? `: ${job.vendor_decline_reason}` : ''}. The office has been told. Call them if that was a mistake.</Notice>
      )}

      {!done && !answered && (
        <Card className="p-4" data-testid="vendor-respond">
          <CardHeader title="Can you take this job?" sub="Let the office know either way, so the tenant is not left waiting." />
          <div className="mt-3 flex flex-col gap-3">
            <ActionForm action={vendorAcceptAction.bind(null, token)} submit="Yes, I'll take it" size="lg" className={form} testId="vendor-accept" />
            <details className="rounded-lg border border-subtle p-3">
              <summary className="flex min-h-11 cursor-pointer items-center text-base font-semibold">No, I can't take it</summary>
              <ActionForm action={vendorDeclineAction.bind(null, token)} submit="Turn the job down" variant="secondary" size="lg" className={`mt-2 ${form}`} testId="vendor-decline">
                <Text label="Why not? (the office sees this)" name="reason" id="decline-reason" minLength={3} maxLength={500} />
              </ActionForm>
            </details>
          </div>
        </Card>
      )}

      {!done && !declined && (
        <Card className="p-4" data-testid="vendor-estimate-card">
          <CardHeader title="Your estimate" sub={job.vendor_estimate ? `You sent ${usd(job.vendor_estimate)}${job.vendor_estimate_note ? ` (${job.vendor_estimate_note})` : ''}. Send again to change it.` : 'What you expect the job to cost. The office may need the owner to approve it before you start.'} />
          <ActionForm action={vendorEstimateAction.bind(null, token)} submit={job.vendor_estimate ? 'Update estimate' : 'Send estimate'} size="lg" variant="secondary" className={`mt-3 ${form}`} testId="vendor-estimate">
            <Text label="Estimate $" name="amount" id="estimate-amount" inputMode="decimal" defaultValue={job.vendor_estimate ? dollars(job.vendor_estimate) : undefined} />
            <Text label="What it covers (optional)" name="note" id="estimate-note" required={false} maxLength={1000} />
          </ActionForm>
        </Card>
      )}

      {!done && !declined && (job.work === 'go' || job.work === 'quote') && (
        <Card className="p-4">
          <CardHeader title={job.work === 'quote' ? 'Need to see it first? Book a visit' : 'When are you going?'} />
          <ActionForm action={vendorScheduleAction.bind(null, token)} submit="Save date" size="lg" className={`mt-3 ${form}`} testId="vendor-schedule">
            <Text label="Date" name="scheduledOn" id="schedule-date" type="date" defaultValue={job.scheduled_on ?? undefined} />
          </ActionForm>
        </Card>
      )}

      {!declined && (
        <Card className="p-4">
          <CardHeader title="Add a photo" sub={done ? 'Anything else the owner should see.' : 'How it looked before, or the work under way. Photos of the finished work go with "Mark job done" below.'} />
          <ActionForm action={vendorPhotoAction.bind(null, token)} submit="Add photo" variant="secondary" size="lg" reset className={`mt-3 ${form}`} testId="vendor-photo">
            <FilePick name="file" label="Photo of the work" button="Take or choose a photo" accept="image/*" capture="environment" required photo large />
          </ActionForm>
        </Card>
      )}

      {!done && !declined && answered && (
        <Card className="p-4" data-testid="vendor-arrived-card">
          <CardHeader title="At the property?" sub={job.vendor_arrived_at ? `You checked in at ${job.vendor_arrived_at}.` : 'Tap when you get there, so the office and the tenant know.'} />
          {!job.vendor_arrived_at && <ActionForm action={vendorArrivedAction.bind(null, token)} submit="I've arrived" size="lg" className={`mt-3 ${form}`} testId="vendor-arrived" />}
        </Card>
      )}

      {!done && !declined && job.work === 'go' && (
        <Card className="p-4">
          <CardHeader title="Finished?" sub="The owner sees these photos as proof of the repair." />
          <ActionForm action={vendorCompleteAction.bind(null, token)} submit="Mark job done" size="lg" className={`mt-3 ${form}`} testId="vendor-complete">
            <FilePick name="photos" label="Photos of the finished work (1 to 3)" button="Take or choose photos" accept="image/*" multiple required photo large hint="Needed" />
            <Text label="What you did" name="note" id="done-note" required={false} />
          </ActionForm>
        </Card>
      )}

      {!declined && (
        <Card className="p-4">
          <CardHeader title="Send your invoice" />
          {job.bills.length > 0 && (
            <ul className="mt-2 text-sm">{job.bills.map((b, i) => <li key={i}>Invoice {b.invoice ?? ''} · {usd(b.amount)} · {b.status === 'paid' ? 'paid' : b.status === 'submitted' ? 'being checked' : 'approved for payment'}</li>)}</ul>
          )}
          <ActionForm action={vendorInvoiceAction.bind(null, token)} submit="Send invoice" size="lg" reset className={`mt-3 ${form}`} testId="vendor-invoice">
            <Text label="Amount $" name="amount" id="invoice-amount" inputMode="decimal" />
            <Text label="Invoice number" name="invoiceNumber" id="invoice-number" required={false} />
            <Text label="Note" name="note" id="invoice-note" required={false} />
            <FilePick name="file" label="Invoice (PDF or photo, optional)" button="Attach the invoice" accept="application/pdf,image/*" large />
          </ActionForm>
        </Card>
      )}
      <p className="text-center text-xs text-fg-3">This link is private to you. Do not share it.</p>
    </main>
  );
}
