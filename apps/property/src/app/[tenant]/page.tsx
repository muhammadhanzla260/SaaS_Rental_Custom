import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { attention, listProperties, trustSummary } from '@rental/property/server';
import { Card, CardHeader, Kpi, LinkButton, Notice, PageTitle } from '@rental/ui';
import { setupTrustAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Panel } from './panel';
import { Page, Text, usd } from './ui';

export const metadata = { title: 'Overview' };

export default async function OverviewPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ setup?: string }> }) {
  const { tenant: slug } = await params;
  const later = (await searchParams).setup === 'later';
  const ctx = await pageContext(slug, 'property.view');
  const [trust, a, properties] = await Promise.all([trustSummary(db, ctx.tenant.id), attention(db, ctx.tenant.id), listProperties(db, ctx.tenant.id)]);
  const base = `/${slug}`;
  const rented = properties.filter((p) => p.leaseId).length;
  const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  const todo = [
    { n: a.disputes, text: s(a.disputes, 'chargeback needs an answer', 'chargebacks need an answer'), href: `${base}/rent/online#problems`, cta: 'Answer it', urgent: true },
    { n: a.paymentIssues, text: s(a.paymentIssues, 'payment needs someone to look', 'payments need someone to look'), href: `${base}/rent/online#problems`, cta: 'Look', urgent: true },
    { n: a.late, text: s(a.late, 'tenant is behind on rent', 'tenants are behind on rent'), href: `${base}/rent`, cta: 'See rent', urgent: true },
    { n: a.overdue, text: s(a.overdue, 'deposit refund is past its deadline', 'deposit refunds are past their deadline'), href: `${base}/move-out`, cta: 'Send refunds', urgent: true },
    { n: a.payouts, text: s(a.payouts, 'owner payout is waiting for a second approver', 'owner payouts are waiting for a second approver'), href: `${base}/payouts`, cta: 'Review' },
    { n: a.months, text: s(a.months, 'month is waiting for approval', 'months are waiting for approval'), href: `${base}/month-end`, cta: 'Review' },
    { n: a.clearing, text: s(a.clearing, 'payment is still clearing', 'payments are still clearing'), href: `${base}/rent#payments`, cta: 'Check payments' },
    { n: a.accounts, text: s(a.accounts, 'owner bank account needs verifying', 'owner bank accounts need verifying'), href: `${base}/payouts`, cta: 'Verify' },
    { n: a.renewals, text: s(a.renewals, 'lease is ending soon with no renewal offer', 'leases are ending soon with no renewal offer'), href: `${base}/leases`, cta: 'Offer renewals' },
    { n: a.ownerFees, text: s(a.ownerFees, 'owner fee is still owed', 'owner fees are still owed'), href: `${base}/payouts#owner-fees`, cta: 'See fees' },
    { n: a.emergencies, text: s(a.emergencies, 'emergency repair is open', 'emergency repairs are open'), href: `${base}/maintenance`, cta: 'See repairs' },
    { n: a.approvals, text: s(a.approvals, 'repair is waiting for approval', 'repairs are waiting for approval'), href: `${base}/maintenance`, cta: 'See approvals' },
    { n: a.vendorBills, text: s(a.vendorBills, 'invoice from a vendor needs checking', 'invoices from vendors need checking'), href: `${base}/bills`, cta: 'Check bills' },
    { n: a.depositsOverdue, text: s(a.depositsOverdue, 'payment is past its trust deposit deadline', 'payments are past their trust deposit deadline'), href: `${base}/rent/deposits`, cta: 'Deposit check' },
    { n: a.reviewsOverdue, text: s(a.reviewsOverdue, 'compliance review is overdue', 'compliance reviews are overdue'), href: `${base}/compliance`, cta: 'See reviews' },
    { n: a.contributions, text: s(a.contributions, 'request for owner money is open', 'requests for owner money are open'), href: `${base}/bills`, cta: 'See requests' },
    { n: a.insurance, text: s(a.insurance, 'vendor has expired or missing insurance', 'vendors have expired or missing insurance'), href: `${base}/vendors`, cta: 'See vendors' },
    { n: a.deposits - a.overdue, text: s(a.deposits - a.overdue, 'deposit to settle after a move-out', 'deposits to settle after move-outs'), href: `${base}/move-out`, cta: 'Settle' },
  ].filter((t) => t.n > 0);

  return (
    <Page>
      <PageTitle title="Overview" sub="What needs you today, and where the money stands." />

      {!trust.ready && !later && (
        <Card className="p-5" id="accounts">
          <CardHeader
            title="First, tell us about your two bank accounts"
            sub="A trust account for money that belongs to owners and tenants, and an operating account for your own. Rent Hatch only keeps the records; the money stays at your bank."
          />
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {ctx.can('property.approve') ? (
              <Panel label="Set up accounts" title="Your bank accounts" sub="Details from your bank statement. To try it out, use routing number 111000025." action={setupTrustAction.bind(null, slug)} submit="Save accounts" testId="trust-form" plus={false}>
                {(['trust', 'operating'] as const).map((k) => (
                  <fieldset key={k} className="stack flex flex-col gap-3 rounded-xl border border-subtle p-4">
                    <legend className="px-1 text-sm font-bold">{k === 'trust' ? 'Trust account (client money)' : 'Operating account (your money)'}</legend>
                    <Text label="Bank name" name={`${k}Institution`} />
                    <Text label="Account name at the bank" name={`${k}Title`} />
                    <Text label="Routing number" name={`${k}Routing`} inputMode="numeric" hint="9 digits, printed on your checks" />
                    <Text label="Account number" name={`${k}Account`} inputMode="numeric" autoComplete="off" />
                  </fieldset>
                ))}
              </Panel>
            ) : <Notice>Ask the broker or an admin to set up the accounts.</Notice>}
            <LinkButton href={`${base}?setup=later`} variant="ghost">Skip for now</LinkButton>
          </div>
        </Card>
      )}
      {!trust.ready && later && (
        <Notice>
          Bank accounts are not set up yet. You can add properties, tenants and bills; recording payments and paying owners need the accounts.{' '}
          <Link href={base} className="font-semibold underline">Set them up</Link>
        </Notice>
      )}
      {trust.problems > 0 && <Notice kind="danger">{trust.problems} money problem(s) need attention. Owners affected cannot be paid until they are resolved.</Notice>}

      {trust.ready && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="trust-summary">
          <Kpi label="Cash in the trust bank" value={usd(trust.cash)} sub="Money that has cleared" />
          <Kpi label="Money you hold for owners" value={usd(trust.ownerFunds)} sub="Including what is still clearing" />
          <Kpi label="Tenant deposits" value={usd(trust.deposits)} sub="Returned at move-out" />
          <Kpi label="Your fees, not yet moved" value={usd(trust.feesDue)} sub="Still in the trust account" />
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <Card className="p-5" data-testid="attention">
          <CardHeader title="Needs your attention" />
          {todo.length === 0 ? (
            <p className="mt-4 flex items-center gap-2 text-sm text-fg-2"><Check className="size-4 text-success-fg" aria-hidden="true" /> Nothing needs you right now.</p>
          ) : (
            <ul className="mt-3 flex flex-col">
              {todo.map((t) => (
                <li key={t.text} className="flex items-center justify-between gap-3 border-t border-subtle py-3 first:border-0">
                  <span className="flex items-center gap-3 text-sm">
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${t.urgent ? 'bg-danger' : 'bg-accent'}`} />
                    {t.text}
                  </span>
                  <Link href={t.href} className="flex shrink-0 items-center gap-1 text-sm font-semibold text-accent-text hover:underline">{t.cta} <ArrowRight className="size-3.5" aria-hidden="true" /></Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <CardHeader title="Quick actions" />
          <div className="mt-3 flex flex-col gap-2">
            {ctx.can('property.manage') && <LinkButton href={`${base}/properties?new=property`} variant="secondary">Add a property</LinkButton>}
            {ctx.can('property.money') && <LinkButton href={`${base}/rent?new=payment`} variant="secondary">Record a payment</LinkButton>}
            {ctx.can('property.money') && <LinkButton href={`${base}/payouts`} variant="secondary">Pay owners</LinkButton>}
            <LinkButton href={`${base}/month-end`} variant="secondary">Close a month</LinkButton>
          </div>
          <p className="mt-4 border-t border-subtle pt-3 text-sm text-fg-2">
            <Link href={`${base}/properties`} className="font-semibold text-fg hover:underline">{s(properties.length, 'property', 'properties')}</Link>
            {' '}· {rented} rented · {properties.length - rented} vacant
          </p>
        </Card>
      </div>
    </Page>
  );
}
