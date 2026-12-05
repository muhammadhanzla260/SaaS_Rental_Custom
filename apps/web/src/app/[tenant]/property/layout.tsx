import { setupProgress } from '@rental/property/server';
import { Topbar } from '@/components/shell/app-shell';
import { db } from '@/server/db';
import { requireVertical } from '@/server/guards';
import { Guide, type Step } from './guide';

/** Property management section: only for workspaces that run it. The top bar carries the menu on narrow screens. */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await requireVertical(slug, 'property');
  const p = await setupProgress(db, ctx.tenant.id);
  const base = `/${slug}/property`;
  const steps: Step[] = [
    { title: 'Set up your bank accounts', why: 'Tell Rent Hatch which account holds client money and which holds your own.', action: 'Set up accounts', href: base, done: p.accounts },
    { title: 'Add your first property', why: 'A home, its owner, your fee and the repair reserve.', action: 'Add a property', href: `${base}/properties?new=property`, done: p.property },
    { title: 'Add the tenant', why: 'Who rents it and how much a month.', action: 'Add a tenant', href: `${base}/properties`, done: p.tenant },
    { title: 'Bill the rent', why: 'Record what the tenant owes. No money moves yet.', action: 'Bill rent', href: `${base}/rent?new=bill`, done: p.billed },
    { title: 'Record the payment', why: 'Enter the check or bank transfer you received.', action: 'Record a payment', href: `${base}/rent?new=payment`, done: p.paid },
    { title: 'Mark the payment cleared', why: 'Once the bank has the money. Until then it cannot be paid to the owner.', action: 'Go to payments', href: `${base}/rent#payments`, done: p.cleared },
    { title: 'Pay the owner', why: 'One person prepares the payout and a second person approves it.', action: 'Go to owner payouts', href: `${base}/payouts`, done: p.payout },
    { title: 'Close the month', why: 'After the month ends, match your bank statement and send owner statements.', action: 'Go to month end', href: `${base}/month-end`, done: p.monthEnd },
  ];
  return (
    <>
      <Topbar crumbs={[{ label: ctx.tenant.name, href: base }, { label: 'Property management' }]} />
      <Guide steps={steps} userId={ctx.user.id} />
      {children}
    </>
  );
}
