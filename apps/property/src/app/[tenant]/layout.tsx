import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { DEFAULT_LOGO_ADJUST, mfaMode, mfaRequirement, themeCss, type Corners } from '@rental/kernel';
import { listUserTenants, twoFactorEnabledFor } from '@rental/platform';
import { canProperty } from '@rental/property';
import { setupProgress, staffMfaRequired } from '@rental/property/server';
import { InlineScript, themeScript } from '@rental/ui/document';
import { AppShell, TenantCard, Topbar } from '@rental/ui/shell';
import { ActivityMount } from '@/components/activity-mount';
import { PROPERTY_NAV } from '@/nav';
import { getIsPlatformAdmin, getTenantContext } from '@/server/context';
import { db } from '@/server/db';
import { requireVertical } from '@/server/guards';
import { EndSupport } from './end-support';
import { Guide, type Step } from './guide';

export async function generateMetadata({ params }: { params: Promise<{ tenant: string }> }): Promise<Metadata> {
  const { tenant } = await getTenantContext((await params).tenant);
  return { title: { default: tenant.name, template: `%s · ${tenant.name}` } };
}

/** The signed-in property workspace: the shared frame, the property nav, and the "next step" guide on every screen. */
export default async function TenantLayout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await requireVertical(slug, 'property');
  const { tenant, role } = ctx;
  // Two-step verification: owners and admins, or every member when the workspace requires it (trust money and tenant records).
  const allStaff = await staffMfaRequired(db, tenant.id).catch(() => true);
  const mfa = ctx.impersonation ? 'none' : mfaRequirement([role], mfaMode(process.env), allStaff);
  const mfaOn = mfa === 'none' ? true : await twoFactorEnabledFor(db, { userId: ctx.user.id });
  if (mfa === 'required' && !mfaOn) redirect(`/account/security?required=1&next=${encodeURIComponent(`/${slug}`)}`);
  const [orgs, platformAdmin] = await Promise.all([listUserTenants(db, ctx.user.id), getIsPlatformAdmin().catch(() => false)]);
  const extra = ctx.membership?.permissions ?? [];

  // Role logic stays on the server: the browser only receives the items this person may see.
  const groups = PROPERTY_NAV.map((g) => ({
    label: g.label,
    items: g.items.filter((it) => canProperty(role, it.permission, extra) || !!ctx.impersonation).map(({ permission: _p, ...it }) => it),
  })).filter((g) => g.items.length);

  const p = await setupProgress(db, tenant.id);
  const base = `/${slug}`;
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
  const sub = ctx.impersonation ? (ctx.impersonation.mode === 'fix' ? 'Support · fix mode (Admin)' : 'Support · read-only') : role.charAt(0).toUpperCase() + role.slice(1);

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: themeCss(tenant.brandColor, tenant.radius as Corners) }} />
      <InlineScript html={themeScript(tenant.themeMode)} />
      <AppShell
        base={base}
        groups={groups}
        header={
          <TenantCard
            name={tenant.name}
            sub={sub}
            brandColor={tenant.brandColor}
            logoUrl={null}
            logoAdjust={DEFAULT_LOGO_ADJUST.icon}
          />
        }
        user={{ name: ctx.user.name, email: ctx.user.email, image: ctx.user.image }}
        jumps={[
          ...orgs.filter((o) => o.slug !== slug).map((o) => ({ label: `Switch to ${o.name}`, href: `/${o.slug}`, hint: 'Organization' })),
          ...(platformAdmin ? [{ label: 'Open the property console', href: '/console', hint: 'Platform' }] : []),
        ]}
      >
        {ctx.impersonation && (
          <div role="status" className="sticky top-0 z-40 bg-danger px-4 py-2 text-center text-[13px] font-semibold text-white dark:text-night">
            {ctx.impersonation.mode === 'fix' ? 'Support session · fix mode: you work as an Admin and changes are real' : 'Support session · read-only'} · every action is audited. Reason: {ctx.impersonation.reason}
            <EndSupport />
          </div>
        )}
        {mfa === 'suggested' && !mfaOn && (
          <div role="status" className="sticky top-0 z-40 bg-info-bg px-4 py-2 text-center text-[13px] font-semibold text-info-fg">
            Protect this workspace: turn on two-step verification for your account.{' '}
            <a href={`/account/security?next=${encodeURIComponent(base)}`} className="underline underline-offset-2">Set it up</a>
          </div>
        )}
        {!ctx.impersonation && ctx.suspended && (
          <div role="status" className="sticky top-0 z-40 bg-warning-bg px-4 py-2 text-center text-[13px] font-semibold text-warning-fg">
            This workspace is suspended. You can look around, but nothing can be changed. Contact support to reactivate it.
          </div>
        )}
        <Topbar crumbs={[{ label: tenant.name, href: base }, { label: 'Property management' }]} />
        {/* The first-visit tour is the customer's, not for platform support (QA AM-06). */}
        {!ctx.impersonation && <Guide steps={steps} userId={ctx.user.id} />}
        {children}
        <ActivityMount slug={slug} />
      </AppShell>
    </>
  );
}
