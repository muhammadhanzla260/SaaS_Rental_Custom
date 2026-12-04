import { requireVertical } from '@/server/guards';

/** Event rental section: not part of a car-only workspace (QA AM-05). */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  await requireVertical((await params).tenant, 'events');
  return children;
}
