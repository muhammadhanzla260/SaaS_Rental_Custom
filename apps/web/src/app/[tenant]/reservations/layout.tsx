import { requireVertical } from '@/server/guards';

/** Car rental section: not part of an event-only workspace (QA AM-05). */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  await requireVertical((await params).tenant, 'cars');
  return children;
}
