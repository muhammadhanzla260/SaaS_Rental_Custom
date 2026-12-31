import { notFound } from 'next/navigation';
import { ownerPayView, payLinkSync } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle } from '@rental/ui';
import { db } from '@/server/db';
import { ActionForm } from '../../[tenant]/action-form';
import { Text, usd } from '../../[tenant]/ui';
import { StripeCheckout } from '../../tenant/[tenant]/stripe-pay';
import { payAction, stripeAction, syncAction } from './actions';

export const metadata = { title: 'Pay', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** An owner pays what was asked of them (the repair reserve, a repair) from a private link. No sign-in. */
export default async function PayPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let v = await ownerPayView(db, token);
  if (!v) notFound();
  if (v.provider === 'stripe' && (v.last === 'started' || v.last === 'pending')) {
    await payLinkSync(db, token).catch(() => null);
    v = (await ownerPayView(db, token)) ?? v;
  }
  const amount = usd(v.amount);
  const contact = [v.phone, v.email].filter(Boolean).join(' or ');
  const open = v.status === 'requested';
  return (
    <main id="main" className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-4 py-8">
      <PageTitle title={open ? `Pay ${amount}` : v.status === 'received' ? 'Thank you, we received it' : 'Nothing to pay'} sub={`${v.property} · ${v.business}`} />
      {open && v.provider === 'test' && <Notice kind="warning">TEST MODE. No money moves and no bank is contacted.</Notice>}
      {open && (v.last === 'returned' || v.last === 'failed') && <Notice kind="danger">Your last payment did not go through. You can try again here.</Notice>}

      <Card className="flex flex-col gap-3 p-5" data-testid="pay-summary">
        <CardHeader title={v.reason} sub={`For ${v.owner}`} />
        <p className="text-3xl font-bold">{amount}</p>
        {v.refund && <p className="rounded-lg bg-success-bg p-3 font-semibold text-success-fg" data-testid="refund-note">{v.refund}</p>}
        {v.reserve && <p className="text-sm text-fg-2">We keep it for you in a trust account, separate from our own money. It is used only for repairs to your home.</p>}
        {v.status === 'received' && <p className="text-sm text-fg-2" role="status">{v.cleared ? 'The payment is complete.' : 'Your payment is on its way. Your bank usually confirms it in a few business days. You do not need to do anything.'}</p>}
        {v.status === 'cancelled' && <p className="text-sm text-fg-2">{v.business} cancelled this request.</p>}
      </Card>

      {open && (
        <Card className="p-5" data-testid="pay-form">
          {v.provider === 'stripe' ? (
            <StripeCheckout slug="" id={token} label={`Pay ${amount}`} start={stripeAction.bind(null, token)} sync={syncAction.bind(null, token)} returnTo={`/pay/${token}`} />
          ) : v.provider === 'test' ? (
            <ActionForm action={payAction.bind(null, token)} submit={`Pay ${amount}`} size="lg" testId="pay-submit" className="flex flex-col gap-4 [&>button]:self-start">
              <Text label="Last 4 digits of your bank account" name="last4" inputMode="numeric" maxLength={4} />
              <label className="flex items-start gap-3 text-sm"><input type="checkbox" name="agree" required className="mt-0.5 size-5 shrink-0" /> <span>I authorize {v.business} to debit {amount} from this bank account once.</span></label>
            </ActionForm>
          ) : (
            <div className="flex flex-col gap-2 text-sm" data-testid="pay-offline">
              <p>Please send {amount} by check or bank transfer.</p>
              {v.payInstructions ? <p className="whitespace-pre-line rounded-lg bg-surface-2 p-3 font-medium">{v.payInstructions}</p> : contact && <p>Ask {v.business} at {contact} how to pay.</p>}
            </div>
          )}
        </Card>
      )}
      <p className="text-center text-sm text-fg-3">{contact ? `Questions? Contact ${v.business} at ${contact}. ` : ''}This link is private to you.</p>
    </main>
  );
}
