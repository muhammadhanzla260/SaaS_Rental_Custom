import { getWebsiteConnection } from '@rental/db';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { WebsiteSettingsView } from './website-settings';

export const metadata = { title: 'Website' };
// "Sync to website" sends every product with its photo inside the request.
export const maxDuration = 60;

export default async function WebsitePage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'settings.manage');
  const connection = await getWebsiteConnection(db, ctx.tenant.id);
  return <WebsiteSettingsView slug={slug} readOnly={ctx.readOnly} connection={connection} />;
}
