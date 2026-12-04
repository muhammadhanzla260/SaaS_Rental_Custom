import { ActivityMount } from '@/components/activity-mount';

/** Onboarding steps land in the platform activity log like the rest of the workspace. */
export default async function OnboardingTenantLayout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  return (
    <>
      <ActivityMount slug={tenant} />
      {children}
    </>
  );
}
