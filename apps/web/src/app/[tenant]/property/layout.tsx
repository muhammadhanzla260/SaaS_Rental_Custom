import { requireVertical } from '@/server/guards';

/** Property management section: only for workspaces that run it. */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  await requireVertical((await params).tenant, 'property');
  return children;
}
