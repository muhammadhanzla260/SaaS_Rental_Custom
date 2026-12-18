'use client';

import { useRouter } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import { useState, useTransition } from 'react';
import { Button, Card, CardHeader, Field, Input, Notice, PageTitle, useToast } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import { disconnectWebsiteAction, saveWebsiteConnectionAction, syncWebsiteAction } from '@/server/actions/website';
import type { SyncReport } from '@/server/website-sync';

type Connection = { url: string; hasKey: boolean; since: string | null; lastSyncAt: string | null; lastSummary: string | null };

export function WebsiteSettingsView({ slug, readOnly, connection }: { slug: string; readOnly: boolean; connection: Connection }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [url, setUrl] = useState(connection.url);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<SyncReport | null>(null);
  const connected = !!connection.url && connection.hasKey;

  const save = () =>
    start(async () => {
      setError(null);
      const r = await saveWebsiteConnectionAction(slug, { url, key });
      if (r.ok) { setKey(''); toast(r.message ?? 'Saved.'); } else setError(r.error);
      router.refresh();
    });
  const sync = () =>
    start(async () => {
      setReport(null);
      const r = await syncWebsiteAction(slug);
      if (r.ok) { setReport(r.data ?? null); toast(r.message ?? 'Done.'); } else toast(r.error, 'error');
      router.refresh();
    });
  const disconnect = () =>
    start(async () => {
      const r = await disconnectWebsiteAction(slug);
      if (r.ok) { setUrl(''); setKey(''); setReport(null); toast(r.message ?? 'Disconnected.'); } else toast(r.error, 'error');
      router.refresh();
    });

  return (
    <>
      <Topbar crumbs={[{ label: 'Settings', href: `/${slug}/settings` }, { label: 'Website' }]} />
      <PageBody wide>
        <PageTitle title="Website" sub="Keep your own website's products in step with Rent Hatch. Add a product here once, press Sync, and it appears on your site." />

        <Card className="flex max-w-3xl flex-col gap-4 p-5 sm:p-6">
          <CardHeader title="Connect your website" sub="Your web developer gives you two things: the sync address of your website and a secret key. Rent Hatch sends each product to that address. It only adds and updates; it never deletes anything from your website." />
          {error && <Notice kind="danger">{error}</Notice>}
          <Field label="Sync address" htmlFor="ws-url" hint="Starts with https://, for example https://www.yoursite.com/api/sync/products">
            <Input id="ws-url" value={url} disabled={readOnly} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.yoursite.com/api/sync/products" />
          </Field>
          <Field label="Secret key" htmlFor="ws-key" hint={connection.hasKey ? 'A key is saved. Leave this empty to keep it; type a new one to replace it.' : 'Paste the key from your web developer. Rent Hatch stores it encrypted and never shows it again.'}>
            <Input id="ws-key" type="password" autoComplete="off" value={key} disabled={readOnly} onChange={(e) => setKey(e.target.value)} placeholder={connection.hasKey ? '••••••••••••' : ''} />
          </Field>
          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              <Button pending={pending} disabled={!url.trim() || (!connection.hasKey && !key.trim())} onClick={save}>{connected ? 'Save and test' : 'Connect and test'}</Button>
              {connected && <Button variant="secondary" disabled={pending} onClick={disconnect}>Disconnect</Button>}
            </div>
          )}
        </Card>

        {connected && (
          <Card className="mt-6 flex max-w-3xl flex-col gap-3 p-5 sm:p-6">
            <CardHeader title="Sync products" sub={`Sends the rental products you added since you connected${connection.since ? ` (${new Date(connection.since).toLocaleDateString()})` : ''}, with their photos. Products you already had are left alone. Draft or Archived products are hidden on the website.`} />
            <div className="flex flex-wrap items-center gap-3">
              {!readOnly && <Button icon={<RefreshCw className="size-4" />} pending={pending} onClick={sync}>Sync to website</Button>}
              {connection.lastSyncAt && <span className="text-[13px] text-fg-2">Last sync {new Date(connection.lastSyncAt).toLocaleString()}: {connection.lastSummary}</span>}
            </div>
            {report && report.notes.length > 0 && <Notice kind="info">{report.notes.map((n) => <div key={n}>{n}</div>)}</Notice>}
            {report && report.failed.length > 0 && (
              <Notice kind="warning">
                {report.failed.map((f) => <div key={f.name}><b>{f.name}</b>: {f.error}</div>)}
              </Notice>
            )}
          </Card>
        )}
      </PageBody>
    </>
  );
}
