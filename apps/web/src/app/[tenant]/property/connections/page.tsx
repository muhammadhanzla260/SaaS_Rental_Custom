import Link from 'next/link';
import { CONNECTION_KINDS, DO_IT_YOURSELF, providerById, providersFor, type ConnectionKind } from '@rental/property';
import { gatewayState, listConnections } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@/components/kit/core';
import { connectTestGatewayAction, gatewayEnabledAction, removeConnectionAction, saveConnectionAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Choose, Page, Text } from '../ui';

export const metadata = { title: 'Connections' };

const TITLE: Record<ConnectionKind, [string, string]> = {
  payments: ['Payments', 'How tenants pay rent.'],
  screening: ['Tenant screening', 'Credit, eviction and criminal checks on applicants.'],
  tax_filing: ['1099 e-filing', 'Filing owner and vendor 1099s with the IRS and the state.'],
};

export default async function ConnectionsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'settings.manage');
  const [saved, gateway] = await Promise.all([listConnections(db, ctx.tenant.id), gatewayState(db, ctx.tenant.id)]);
  const online = !!gateway?.enabled;

  return (
    <Page>
      <PageTitle title="Connections" sub="Connecting a service is optional. Every job here also works by hand, so you can start today and connect later." />
      <p className="text-sm"><Link href={`/${slug}/property/settings`} className="text-accent-text hover:underline">← Back to Settings</Link></p>

      {CONNECTION_KINDS.map((kind) => {
        const c = saved.find((x) => x.kind === kind);
        const current = c ? providerById(c.provider) : null;
        const diy = DO_IT_YOURSELF[kind];
        return (
          <Card key={kind} className="p-5" data-testid={`connection-${kind}`}>
            <CardHeader title={TITLE[kind][0]} sub={TITLE[kind][1]} />

            {kind === 'payments' && (
              <div className="mt-3 flex flex-col gap-2" data-testid="payment-choice">
                <p className="text-sm font-medium">How do you want to take payments?</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone={online ? 'neutral' : 'success'}>{online ? 'Record by hand' : 'Record by hand (in use)'}</Pill>
                  <Pill tone={online ? 'success' : 'neutral'}>{online ? 'Also online (in use)' : 'Also online'}</Pill>
                </div>
                <p className="text-sm text-fg-3">Recording by hand always stays on, even with a processor connected.</p>
                {gateway ? (
                  <div className="flex flex-wrap gap-2">
                    <ActionForm action={gatewayEnabledAction.bind(null, slug)} submit={online ? 'Record by hand only' : 'Also take payments online'} variant="secondary" hidden={{ on: String(!online) }} testId="payment-choice-toggle" />
                    <Link href={`/${slug}/property/rent/online`} className="self-center text-sm text-accent-text hover:underline">Online payments →</Link>
                  </div>
                ) : <p className="text-sm text-fg-3">To also take payments online, connect a processor below.</p>}
              </div>
            )}

            <div className="mt-4 rounded-md border border-line p-4">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium">{diy.title}</p>
                {!c && <Pill tone="success">In use</Pill>}
              </div>
              <p className="mt-1 text-sm text-fg-3">{diy.text}</p>
            </div>

            {c && current && (
              <div className="mt-4 flex flex-col gap-2 rounded-md border border-line p-4" data-testid={`saved-${kind}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium">{current.name}</p>
                  <Pill tone={c.mode === 'live' ? 'info' : 'warning'}>{c.mode === 'live' ? 'Live keys' : 'Test keys'}</Pill>
                  <Pill tone="neutral">Keys saved {c.updatedAt}{c.hint ? ` · ${c.hint}` : ''}</Pill>
                </div>
                {!current.live && <Notice>Your keys are saved and locked away. Rent Hatch switches this connection on once it has been tested with {current.name}; until then keep using the way above.</Notice>}
                <div><ActionForm action={removeConnectionAction.bind(null, slug)} submit="Remove these keys" variant="ghost" hidden={{ kind }} confirm={`Remove the ${current.name} keys?`} /></div>
              </div>
            )}

            <div className="mt-4 flex flex-col gap-3">
              <p className="text-sm font-medium">{c ? 'Switch to another service' : 'Or connect a service'}</p>
              {providersFor(kind).map((p) => (
                <Panel key={p.id} label={`Connect ${p.name}`} title={`Connect ${p.name}`} sub={p.summary} action={saveConnectionAction.bind(null, slug)} submit="Save keys" testId={`connect-${p.id}`} hidden={{ provider: p.id }} variant="secondary" plus={false}>
                  <div className="flex flex-col gap-3 text-sm sm:col-span-2">
                    <p><span className="font-medium">Cost: </span>{p.cost}</p>
                    <div>
                      <p className="font-medium">How to get your keys</p>
                      <ol className="ml-5 list-decimal">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                    </div>
                    <p><a href={p.signUpUrl} target="_blank" rel="noopener noreferrer" className="text-accent-text hover:underline">Sign up or sign in at {new URL(p.signUpUrl).hostname} ↗</a></p>
                    {kind === 'payments' && gateway?.webhookUrl && <p className="text-fg-3">Webhook address: <span className="mono break-all">{gateway.webhookUrl}</span></p>}
                    <p className="text-fg-3">Paste the keys yourself. Never send them by email or chat. Once saved they cannot be read back, only replaced.</p>
                  </div>
                  {p.fields.map((x) => (
                    <Text key={x.key} label={x.label} name={x.key} type={x.secret ? 'password' : 'text'} autoComplete="off" placeholder={x.hint} required />
                  ))}
                  <Choose label="Keys for" name="mode" defaultValue="sandbox">
                    <option value="sandbox">Testing (sandbox)</option>
                    <option value="live">Live</option>
                  </Choose>
                </Panel>
              ))}
              {kind === 'payments' && !gateway && (
                <div className="rounded-md border border-dashed border-line p-4 text-sm">
                  <p>Want to see online payments work first? Connect the test processor: it moves no money.</p>
                  <div className="mt-2"><ActionForm action={connectTestGatewayAction.bind(null, slug)} submit="Try it with the test processor" variant="ghost" testId="connections-test-gateway" /></div>
                </div>
              )}
            </div>
          </Card>
        );
      })}
    </Page>
  );
}
