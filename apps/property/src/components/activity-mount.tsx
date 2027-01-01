import { Suspense } from 'react';
import { ActivityTracker } from './activity-tracker';

/** The browser side of the platform activity log, for signed-in areas (reads the address, so it sits in Suspense). */
export function ActivityMount({ slug, portal }: { slug?: string | null; portal?: 'owner' | 'tenant' | null }) {
  return (
    <Suspense fallback={null}>
      <ActivityTracker slug={slug ?? null} portal={portal ?? null} />
    </Suspense>
  );
}
