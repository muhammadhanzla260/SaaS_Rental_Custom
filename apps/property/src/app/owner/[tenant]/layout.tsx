import { ActivityMount } from '@/components/activity-mount';

/** The owner portal of a workspace: its pages, plus the activity log (only for the signed-in owner of this workspace; checked on the server). */
export default async function OwnerPortalLayout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  return (
    <>
      {children}
      <ActivityMount slug={tenant} portal="owner" />
    </>
  );
}
