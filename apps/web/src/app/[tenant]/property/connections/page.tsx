import Link from 'next/link';
import { CONNECTION_KINDS, DO_IT_YOURSELF, providerById, providersFor, type ConnectionKind } from '@rental/property';
import { feedTargets, gatewayState, listBankFeeds, listConnections, plaidReady, stripeEnvKeys } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@/components/kit/core';
import { connectStripeGatewayAction, connectTestGatewayAction, gatewayEnabledAction, removeConnectionAction, saveConnectionAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { assignFeedAccountAction, disconnectBankFeedAction, syncBankFeedAction } from '@/server/actions/bank-feed';
import { ActionForm } from '../action-form';
import { ConnectBank } from '../connect-bank';
import { Panel } from '../panel';
import { Choose, Page, Text } from '../ui';

export const metadata = { title: 'Connections' };

type Feeds = Awaited<ReturnType<typeof listBankFeeds>>;
type Targets = Awaited<ReturnType<typeof feedTargets>>;
const FEED_STATUS = { active: ['success', 'Connected'], login_required: ['warning', 'Needs you to sign in again'], error: ['danger', 'Problem syncing'], removed: ['neutral', 'Removed'] } as const;

/**
 * The bank feed (Plaid): sign in to the bank once and transactions flow in. Optional: statements can
 * always be imported by hand at month end, and deposits recorded by hand.
 */
function BankFeeds({ slug, feeds, targets, ready, when }: { slug: string; feeds: Feeds; targets: Targets; ready: boolean; when: (v: string) => string }) {
  const trustLinked = feeds.some((f) => f.accounts.some((a) => targets.some((t) => t.kind === 'trust' && t.id === a.bankAccountId)));
  return (
    <Card className="p-5" data-testid="bank-feed">
      <CardHeader title="Bank account feed" sub="Sign in to your bank once and its transactions come into Rent Hatch: deposits are checked off for you and the month-end statement fills itself. Nothing is posted to your books without you." />
      <div className="mt-4 rounded-md border border-line p-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">Do it yourself</p>
          {!feeds.length && <Pill tone="success">In use</Pill>}
        </div>
        <p className="mt-1 text-sm text-fg-3">Record each deposit on the Deposit check page, and paste or upload the bank statement at month end.</p>
      </div>

      {feeds.map((f) => (
        <div key={f.id} className="mt-4 flex flex-col gap-3 rounded-md border border-line p-4" data-testid="bank-feed-item">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{f.institution ?? 'Your bank'}</p>
            <Pill tone={FEED_STATUS[f.status][0]}>{FEED_STATUS[f.status][1]}</Pill>
            {f.lastSyncedAt && <Pill tone="neutral">Last sync {when(f.lastSyncedAt)}</Pill>}
          </div>
          {f.lastError && <Notice kind={f.status === 'login_required' ? 'warning' : 'danger'}>{f.lastError}</Notice>}
          {(() => {
            // Checking and savings can be the trust or operating account; loans, cards and investments cannot.
            const bank = f.accounts.filter((a) => a.type === 'depository' || a.bankAccountId);
            const other = f.accounts.filter((a) => !bank.includes(a));
            return (
              <>
                <ul className="flex flex-col gap-2">
                  {bank.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-end justify-between gap-3 border-t border-subtle pt-2 text-sm" data-testid="bank-feed-account">
                      <span>
                        <span className="font-semibold">{a.name}</span>{a.mask ? ` ····${a.mask}` : ''}
                        <span className="block text-xs text-fg-3">{[a.subtype ?? a.type, `${a.lines} line(s) brought in`].filter(Boolean).join(' · ')}</span>
                      </span>
                      <ActionForm action={assignFeedAccountAction.bind(null, slug)} submit="Save" variant="secondary" hidden={{ id: a.id }} className="flex flex-wrap items-end gap-2">
                        <Choose label="This account is" name="bankAccountId" id={`feed-${a.id}`} defaultValue={a.bankAccountId ?? ''}>
                          <option value="">Not used</option>
                          {targets.map((t) => <option key={t.id} value={t.id}>{t.kind === 'trust' ? 'Trust account' : 'Operating account'} ({t.label.split(' · ').slice(1).join(' · ')})</option>)}
                        </Choose>
                      </ActionForm>
                    </li>
                  ))}
                </ul>
                {other.length > 0 && (
                  <details className="text-sm">
                    <summary className="flex min-h-11 cursor-pointer items-center text-fg-2">Other accounts at this bank ({other.length}): loans, cards and investments are not used</summary>
                    <p className="text-xs text-fg-3">{other.map((a) => `${a.name}${a.mask ? ` ····${a.mask}` : ''}`).join(' · ')}</p>
                  </details>
                )}
              </>
            );
          })()}
          <div className="flex flex-wrap gap-2">
            {f.status === 'login_required'
              ? <ConnectBank slug={slug} feedId={f.id} label="Reconnect" testId="bank-feed-reconnect" />
              : <ActionForm action={syncBankFeedAction.bind(null, slug)} submit="Sync now" variant="secondary" hidden={{ id: f.id }} testId="bank-feed-sync" />}
            <ActionForm action={disconnectBankFeedAction.bind(null, slug)} submit="Disconnect" variant="ghost" hidden={{ id: f.id }} confirm={`Disconnect ${f.institution ?? 'this bank'}? Rent Hatch stops receiving its transactions; lines already brought in stay.`} />
          </div>
        </div>
      ))}

      {feeds.length > 0 && !trustLinked && <Notice kind="info" className="mt-4">Choose which connected account is your trust account. Deposits are only checked against the trust account.</Notice>}

      <div className="mt-4 flex flex-col gap-2">
        {ready ? (
          <>
            <div><ConnectBank slug={slug} label={feeds.length ? 'Connect another bank' : 'Connect bank'} variant={feeds.length ? 'secondary' : 'primary'} testId="bank-feed-connect" /></div>
            <p className="text-xs text-fg-3">Connected through Plaid. You sign in on your bank&apos;s own screen; Rent Hatch never sees your bank password and can only read transactions, not move money.</p>
          </>
        ) : <p className="text-sm text-fg-3">Bank feeds are not switched on for this server yet. Ask Rent Hatch support.</p>}
      </div>
    </Card>
  );
}

const TITLE: Record<ConnectionKind, [string, string]> = {
  payments: ['Payments', 'How tenants pay rent.'],
  screening: ['Tenant screening', 'Credit, eviction and criminal checks on applicants.'],
  tax_filing: ['1099 e-filing', 'Filing owner and vendor 1099s with the IRS and the state.'],
};

export default async function ConnectionsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'settings.manage');
  const money = ctx.can('property.money');
  const [saved, gateway, feeds, targets] = await Promise.all([listConnections(db, ctx.tenant.id), gatewayState(db, ctx.tenant.id), money ? listBankFeeds(db, ctx.tenant.id) : [], money ? feedTargets(db, ctx.tenant.id) : []]);
  const online = !!gateway?.enabled;

  return (
    <Page>
      <PageTitle title="Connections" sub="Connecting a service is optional. Every job here also works by hand, so you can start today and connect later." />
      <p className="text-sm"><Link href={`/${slug}/property/settings`} className="text-accent-text hover:underline">← Back to Settings</Link></p>

      {money && <BankFeeds slug={slug} feeds={feeds} targets={targets} ready={plaidReady()} when={(v) => new Date(v).toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, dateStyle: 'medium', timeStyle: 'short' })} />}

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
                {c.provider === 'stripe' && gateway?.provider === 'stripe' && <Pill tone="success">Connected to Stripe{gateway.sandbox ? ' (testing)' : ''}</Pill>}
                {c.provider === 'stripe' && gateway?.provider !== 'stripe' && (
                  <div className="flex flex-col gap-1">
                    <p className="text-sm text-fg-3">Keys are saved. Next, Rent Hatch checks them with Stripe and switches online bank payments on.</p>
                    <div><ActionForm action={connectStripeGatewayAction.bind(null, slug)} submit="Check the keys with Stripe and turn it on" testId="connect-stripe-gateway" /></div>
                  </div>
                )}
                {!current.live && <Notice>Your keys are saved and locked away. Rent Hatch switches this connection on once it has been tested with {current.name}; until then keep using the way above.</Notice>}
                <div><ActionForm action={removeConnectionAction.bind(null, slug)} submit="Remove these keys" variant="ghost" hidden={{ kind }} confirm={`Remove the ${current.name} keys?`} /></div>
              </div>
            )}

            {kind === 'payments' && !c && stripeEnvKeys() && (
              <div className="mt-4 flex flex-col gap-2 rounded-md border border-line p-4" data-testid="stripe-env">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium">Stripe (bank transfer)</p>
                  <Pill tone="warning">Test keys from this server</Pill>
                  {gateway?.provider === 'stripe' && <Pill tone="success">Connected to Stripe (testing)</Pill>}
                </div>
                <p className="text-sm text-fg-3">This server has Stripe test keys in its settings, so you need not paste any. They are for testing on this computer only; a real business saves its own keys below.</p>
                {gateway?.provider !== 'stripe' && <div><ActionForm action={connectStripeGatewayAction.bind(null, slug)} submit="Check the keys with Stripe and turn it on" testId="connect-stripe-env" /></div>}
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
                    {p.id === 'stripe' && <p className="text-fg-3">Nothing else to copy: when you turn it on, Rent Hatch sets up the connection in your Stripe account by itself, and removes it if you remove the keys.</p>}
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
