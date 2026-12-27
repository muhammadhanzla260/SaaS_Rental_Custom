import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { can } from '@rental/core';
import { themeCss, type Corners } from '@rental/kernel';
import { TenantThemeDefault } from '@/components/theme';
import { InlineScript } from '@rental/ui/document';
import { themeScript } from '@rental/ui/document';
import { fileUrl } from '@/lib/urls';
import { ActivityMount } from '@/components/activity-mount';
import { getTenantContext, portalPerson } from '@/server/context';
import { supportCoachChoices } from '@/server/support-coach';
import { SupportBar, SupportCoachPicker } from './support';
import { PortalChrome } from './portal-chrome';

export async function generateMetadata({ params }: { params: Promise<{ tenant: string }> }): Promise<Metadata> {
  const { tenant } = await getTenantContext((await params).tenant);
  return { title: { default: `${tenant.name} · Coach Portal`, template: `%s · ${tenant.name} Coach Portal` } };
}

/** The coach portal (phone first, 390 × 844): its own chrome, no staff sidebar. */
export default async function CoachLayout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await getTenantContext(slug);
  // Staff use the staff app; a support session may look at the portal.
  if (!ctx.impersonation && !can(ctx.role, 'coach.portal', ctx.membership?.permissions ?? [])) redirect(`/${slug}`);
  const { tenant } = ctx;
  // A support session works as one coach: until it picks one, the portal shows the picker.
  const me = portalPerson(ctx);
  const support = ctx.impersonation;
  const choices = support && !me ? await supportCoachChoices(tenant.id) : [];
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: themeCss(tenant.brandColor, tenant.radius as Corners) }} />
      <TenantThemeDefault mode={tenant.themeMode} />
      <InlineScript html={themeScript(tenant.themeMode)} />
      <ActivityMount slug={slug} />
      <PortalChrome
        slug={slug}
        orgName={tenant.name}
        logoUrl={fileUrl(tenant.id, tenant.logoFileId)}
        user={{ name: me?.name ?? ctx.user.name, image: me ? me.image : (ctx.user.image ?? null) }}
        readOnly={ctx.readOnly}
        support={!!support}
        supportBar={support ? <SupportBar slug={slug} mode={support.mode} reason={support.reason} coachName={me?.name ?? null} /> : null}
        showHours={ctx.prefs.payroll.enabled && !!me}
      >
        {me ? children : <SupportCoachPicker slug={slug} choices={choices.map((c) => ({ id: c.id, name: c.name, email: c.email, image: c.image, role: c.role }))} />}
      </PortalChrome>
    </>
  );
}
