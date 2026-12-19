import { notFound } from 'next/navigation';
import { applicationByToken, applicationFeeSync, applicationFeeView } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@rental/ui';
import { db } from '@/server/db';
import { ActionForm } from '../../../[tenant]/action-form';
import { Text, usd } from '../../../[tenant]/ui';
import { StripeCheckout } from '../../../tenant/[tenant]/stripe-pay';
import { feePayAction, feeStripeAction, feeSyncAction } from './actions';

export const metadata = { title: 'Your application', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const TONE: Record<string, 'info' | 'success' | 'danger' | 'neutral' | 'warning'> = {
  submitted: 'info', screening: 'warning', approved: 'success', leased: 'success', denied: 'danger', withdrawn: 'neutral',
};

/** The applicant's private status page. */
export default async function ApplicationStatusPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ new?: string }> }) {
  const [{ token }, { new: fresh }] = await Promise.all([params, searchParams]);
  let v = await applicationFeeView(db, token);
  if (v && (v.opened || v.pending)) {
    await applicationFeeSync(db, token).catch(() => null);
    v = await applicationFeeView(db, token);
  }
  const a = await applicationByToken(db, token);
  if (!a || !v) notFound();
  const amount = usd(Number(a.fee));
  const here = `/apply/status/${token}`;
  return (
    <main id="main" className="mx-auto flex w-full max-w-[600px] flex-col gap-4 px-4 py-8">
      <PageTitle title={`Application ${a.number}`} sub={`${a.headline} · ${a.business}`} />
      {a.finished ? <Notice kind="success">Your application is in, and {a.business} can review it. {fresh ? 'We emailed you this page’s link; keep it to check how it is going.' : 'This page always shows where it stands.'}</Notice>
        : v.provider && a.status === 'submitted' && <Notice kind="warning">One step left. Your answers are saved, but {a.business} reviews your application only after the fee is paid.</Notice>}
      <Card className="flex flex-col gap-3 p-5" data-testid="application-status">
        <div><Pill tone={a.finished ? TONE[a.status] ?? 'neutral' : 'warning'}>{a.statusText}</Pill></div>
        <dl className="grid gap-2 text-sm">
          <div><dt className="text-fg-3">Sent</dt><dd>{a.submitted}</dd></div>
          {Number(a.fee) > 0 && (
            <div><dt className="text-fg-3">Application fee</dt>
              <dd>{usd(Number(a.fee))}: {a.fee_status === 'paid' ? 'paid' : a.fee_status === 'waived' ? 'waived' : v.pending ? 'your payment is on its way. Your bank usually confirms it in a few business days.' : v.provider ? 'not paid yet.' : `not paid yet. ${a.business} will tell you how to pay.`}</dd></div>
          )}
          <div><dt className="text-fg-3">Questions</dt><dd>{a.business}{a.phone ? ` · ${a.phone}` : ''}</dd></div>
        </dl>
      </Card>
      {v.provider && (
        <Card className="flex flex-col gap-4 p-5" data-testid="fee-pay">
          <CardHeader title={`Pay the ${amount} application fee`} />
          {v.failed && <Notice kind="danger">Your last payment did not go through. You can try again here.</Notice>}
          {v.provider === 'stripe' ? (
                <StripeCheckout slug="" id={token} label={`Pay ${amount}`} start={feeStripeAction.bind(null, token)} sync={feeSyncAction.bind(null, token)} returnTo={here} />
              ) : (
                <>
                  <Notice kind="warning">TEST MODE. No money moves and no bank is contacted.</Notice>
                  <ActionForm action={feePayAction.bind(null, token)} submit={`Pay ${amount}`} size="lg" testId="fee-pay-form" className="flex flex-col gap-4 [&>button]:self-start">
                    <Text label="Last 4 digits of your bank account" name="last4" inputMode="numeric" maxLength={4} />
                    <label className="flex items-start gap-3 text-sm"><input type="checkbox" name="agree" required className="mt-0.5 size-5 shrink-0" /> <span>I authorize {a.business} to debit {amount} from this bank account once.</span></label>
                  </ActionForm>
                </>
              )}
        </Card>
      )}
      <p className="text-center text-xs text-fg-3">This link is private to you. Do not share it.</p>
    </main>
  );
}
