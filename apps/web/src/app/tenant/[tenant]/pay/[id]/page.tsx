import Link from 'next/link';
import { notFound } from 'next/navigation';
import { portalFor, syncStripePayment, tenantCheckout } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@/components/kit/core';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';
import { ActionForm } from '../../../../[tenant]/property/action-form';
import { Text, usd } from '../../../../[tenant]/property/ui';
import { cancelPaymentAction, submitCheckoutAction } from '../../actions';
import { StripeCheckout } from '../../stripe-pay';

export const metadata = { title: 'Pay rent' };

/**
 * Checkout. With the test processor this page stands in for the processor's own checkout and says so;
 * a real processor's hosted page or embedded form replaces the form below.
 */
export default async function CheckoutPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const user = await requireUser(`/tenant/${slug}/pay/${id}`);
  const me = /^[a-z0-9-]{1,60}$/.test(slug) && /^[0-9a-f-]{36}$/.test(id) ? await portalFor(db, user.id, slug, 'tenant') : null;
  if (!me) notFound();
  let pay = await tenantCheckout(db, me.tenant_id, me.party_id, id).catch(() => null);
  if (!pay) notFound();
  // Coming back from the bank form, or reloading: ask Stripe what happened, so the page is right before the webhook arrives.
  if (pay.provider === 'stripe' && (pay.status === 'started' || pay.status === 'pending')) {
    await syncStripePayment(db, me.tenant_id, me.party_id, id).catch(() => null);
    pay = (await tenantCheckout(db, me.tenant_id, me.party_id, id).catch(() => null)) ?? pay;
  }
  const total = pay.amount + pay.fee;

  return (
    <main id="main" className="mx-auto flex w-full max-w-[560px] flex-col gap-5 px-4 py-6">
      <PageTitle title="Pay rent" sub={`${pay.property} · ${me.business}`} />
      {pay.test && <Notice kind="warning">TEST MODE. This is the test processor: no money moves and no bank is contacted.</Notice>}
      <Card className="flex flex-col gap-3 p-5" data-testid="checkout">
        <CardHeader title={`Pay ${usd(total)}`} sub={pay.fee ? `${usd(pay.amount)} rent and charges + ${usd(pay.fee)} online payment fee` : 'From your bank account'} />
        {pay.status === 'started' && pay.provider === 'stripe' ? (
          <>
            <StripeCheckout slug={slug} id={pay.id} label={`Pay ${usd(total)}`} />
            <ActionForm action={cancelPaymentAction.bind(null, slug, pay.id)} submit="Cancel" variant="ghost" />
          </>
        ) : pay.status === 'started' ? (
          <>
            <ActionForm action={submitCheckoutAction.bind(null, slug, pay.id)} submit={`Pay ${usd(total)}`} testId="checkout-form" className="flex flex-col gap-4 [&>button]:self-start">
              <Text label="Last 4 digits of your bank account" name="last4" inputMode="numeric" maxLength={4} />
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="agree" className="mt-1" /> <span>I authorise {me.business} to debit {usd(total)} from this bank account once.</span></label>
            </ActionForm>
            <ActionForm action={cancelPaymentAction.bind(null, slug, pay.id)} submit="Cancel" variant="ghost" />
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <Pill tone={pay.status === 'returned' ? 'danger' : pay.status === 'cancelled' ? 'neutral' : 'success'}>
              {pay.status === 'pending' ? 'Sent: clearing' : pay.status === 'settled' ? 'Received' : pay.status === 'returned' ? 'Bounced' : 'Cancelled'}
            </Pill>
            <Link href={`/tenant/${slug}`} className="text-sm font-semibold text-accent-text hover:underline">Back to my rent</Link>
          </div>
        )}
      </Card>
    </main>
  );
}
