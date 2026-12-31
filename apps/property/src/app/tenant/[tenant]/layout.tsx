import { ActivityMount } from '@/components/activity-mount';

/** The tenant portal of a workspace: its pages, plus the activity log (only for the signed-in tenant of this workspace; checked on the server). */
export default async function TenantPortalLayout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  return (
    <>
      {children}
      <ActivityMount slug={tenant} portal="tenant" />
    </>
  );
}
