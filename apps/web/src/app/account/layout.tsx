import { ActivityMount } from '@/components/activity-mount';

/** Signed-in pages outside a workspace: the platform activity log still records them (tied to the person). */
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ActivityMount />
      {children}
    </>
  );
}
