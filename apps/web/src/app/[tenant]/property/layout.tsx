import { Topbar } from '@/components/shell/app-shell';
import { requireVertical } from '@/server/guards';

/** Property management section: only for workspaces that run it. The top bar carries the menu on narrow screens. */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await requireVertical(slug, 'property');
  return (
    <>
      <Topbar crumbs={[{ label: ctx.tenant.name, href: `/${slug}/property` }, { label: 'Property management' }]} />
      {children}
    </>
  );
}
