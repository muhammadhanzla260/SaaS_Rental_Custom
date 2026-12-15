'use client';

import { useRouter } from 'next/navigation';
import { ExternalLink, RotateCcw, Upload } from 'lucide-react';
import { useState, useTransition } from 'react';
import { DEFAULT_SITE_PRICING, SITE_VFEATURES_MAX, usd, type SiteCycle, type SitePlan, type SitePrice, type SitePricing, type SiteVerticalId, type SiteVPlan, type SiteVPricing } from '@rental/core/site-pricing';
import { AffixInput, Button, Card, Checkbox, Field, Input, Notice, PageTitle, Pill, Segmented, Textarea, useToast } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import type { SitePricingVersion } from '@rental/db';
import { saveSitePricingAction } from '@/server/actions/site-pricing';

const CYCLES = [{ value: 'y', label: 'Yearly' }, { value: 'm', label: 'Monthly' }] as const;
type Biz = 'events' | SiteVerticalId;
const BIZ = [{ value: 'events', label: 'Event rental' }, { value: 'property', label: 'Property management' }, { value: 'cars', label: 'Car rental' }] as const;
const STATUS = [{ value: 'live', label: 'Prices live' }, { value: 'early', label: 'Early access' }, { value: 'soon', label: 'Coming soon' }] as const;
const STATUS_HELP = {
  live: 'The website shows these plans with their prices.',
  early: 'The website shows the plans and what they include, without amounts, and asks visitors to get early access.',
  soon: 'The website shows a coming-soon panel instead of plans. The plans below are kept for launch.',
} as const;
const UNIT = { mo: 'per month', user: 'per user per month', location: 'per location per month' } as const;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Number box: blank means null when `nullable`, otherwise 0. */
function Num({ id, value, onChange, nullable, prefix = '$', placeholder }: { id: string; value: number | null; onChange: (v: number | null) => void; nullable?: boolean; prefix?: string; placeholder?: string }) {
  return (
    <AffixInput
      id={id}
      prefix={prefix || undefined}
      inputMode="decimal"
      placeholder={placeholder}
      value={value === null ? '' : String(value)}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^\d.]/g, '');
        onChange(raw === '' ? (nullable ? null : 0) : Number(raw));
      }}
    />
  );
}

function PriceFields({ id, label, p, onChange }: { id: string; label: string; p: SitePrice; onChange: (p: SitePrice) => void }) {
  const bad = p.was !== null && p.was <= p.pay;
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={`${label}: customer pays`} htmlFor={`${id}-pay`}><Num id={`${id}-pay`} value={p.pay} onChange={(v) => onChange({ ...p, pay: v ?? 0 })} /></Field>
      <Field label="Crossed-out price" htmlFor={`${id}-was`} optional error={bad ? 'Must be higher than the payable price.' : undefined}>
        <Num id={`${id}-was`} value={p.was} nullable placeholder="None" onChange={(v) => onChange({ ...p, was: v })} />
      </Field>
    </div>
  );
}

function Preview({ p, cycle, offer }: { p: SitePlan; cycle: SiteCycle; offer: string }) {
  const pr = p[cycle];
  return (
    <div className={p.popular ? 'rounded-2xl bg-[#0B0D12] p-4 text-white' : 'rounded-2xl border border-subtle bg-surface p-4'}>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-lg">{p.name}</strong>
        {pr.was !== null && offer && <span className="rounded-full bg-[#D4FF3A] px-2 py-0.5 text-xs font-bold text-[#0B0D12]">{offer}</span>}
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        {pr.was !== null && <s className="text-lg opacity-50">{usd(pr.was)}</s>}
        <strong className="text-3xl">{p.from ? `From ${usd(pr.pay)}` : usd(pr.pay)}</strong>
        {!p.from && <span className="text-sm opacity-60">/ month</span>}
      </div>
      <span className="text-xs opacity-60">{p.from ? 'yearly or monthly' : cycle === 'y' ? 'billed yearly' : 'billed monthly'}</span>
    </div>
  );
}

/** One business's plans (property management or car rental). */
function VEditor({ v, label, cycle, setCycle, onChange }: { v: SiteVPricing; label: string; cycle: SiteCycle; setCycle: (c: SiteCycle) => void; onChange: (v: SiteVPricing) => void }) {
  const setPlan = (i: number, patch: Partial<SiteVPlan>) => onChange({ ...v, plans: v.plans.map((p, j) => (j === i ? { ...p, ...patch } : patch.popular ? { ...p, popular: false } : p)) });
  return (
    <>
      <Card className="flex flex-col gap-4 p-5">
        <h2 className="text-base font-semibold">{label} on the website</h2>
        <Segmented label="What the pricing page shows" options={STATUS} value={v.status} onChange={(status) => onChange({ ...v, status })} />
        <p className="text-sm text-muted">{STATUS_HELP[v.status]}</p>
        <Field label="Headline" htmlFor={`${label}-h`}><Input id={`${label}-h`} value={v.headline} maxLength={120} onChange={(e) => onChange({ ...v, headline: e.target.value })} /></Field>
        <Field label="Intro" htmlFor={`${label}-i`}><Textarea id={`${label}-i`} rows={2} value={v.intro} maxLength={400} onChange={(e) => onChange({ ...v, intro: e.target.value })} /></Field>
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Plans</h2>
        <Segmented label="Preview billing" options={CYCLES} value={cycle} onChange={setCycle} size="sm" />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        {v.plans.map((p, i) => (
          <Card key={p.id} className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold">{p.name || p.id}</h3>
              {p.popular && <Pill tone="success">Most popular</Pill>}
              {p.from && <Pill tone="info">Shown as “From”</Pill>}
            </div>
            <div className={p.popular ? 'rounded-2xl bg-[#0B0D12] p-4 text-white' : 'rounded-2xl border border-subtle bg-surface p-4'}>
              <strong className="text-lg">{p.name}</strong>
              <div className="mt-2 flex items-baseline gap-2">
                {v.status !== 'live' ? <strong className="text-xl">{v.status === 'early' ? 'Early-access price' : 'Coming soon'}</strong> : <>
                  {p[cycle].was !== null && <s className="text-lg opacity-50">{usd(p[cycle].was!)}</s>}
                  <strong className="text-3xl">{p.from ? `From ${usd(p[cycle].pay)}` : usd(p[cycle].pay)}</strong><span className="text-sm opacity-60">{p.unit}</span>
                </>}
              </div>
              {p.note && <span className="text-xs opacity-60">{p.note}</span>}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Plan name" htmlFor={`${p.id}-vn`}><Input id={`${p.id}-vn`} value={p.name} maxLength={40} onChange={(e) => setPlan(i, { name: e.target.value })} /></Field>
              <Field label="Who it is for" htmlFor={`${p.id}-vw`}><Input id={`${p.id}-vw`} value={p.who} maxLength={200} onChange={(e) => setPlan(i, { who: e.target.value })} /></Field>
              <Field label="Price unit" htmlFor={`${p.id}-vu`} hint="For example “/door/mo”"><Input id={`${p.id}-vu`} value={p.unit} maxLength={30} onChange={(e) => setPlan(i, { unit: e.target.value })} /></Field>
              <Field label="Small print" htmlFor={`${p.id}-vt`} optional hint="For example “Minimum 25 doors”"><Input id={`${p.id}-vt`} value={p.note} maxLength={80} onChange={(e) => setPlan(i, { note: e.target.value })} /></Field>
            </div>
            <PriceFields id={`${p.id}-vy`} label="Yearly (per unit per month)" p={p.y} onChange={(y) => setPlan(i, { y })} />
            <PriceFields id={`${p.id}-vm`} label="Monthly" p={p.m} onChange={(m) => setPlan(i, { m })} />
            <Field label="What is included" htmlFor={`${p.id}-vf`} hint={`One per line, up to ${SITE_VFEATURES_MAX}.`}>
              <Textarea id={`${p.id}-vf`} rows={5} value={p.features.join('\n')} onChange={(e) => setPlan(i, { features: e.target.value.split('\n').slice(0, SITE_VFEATURES_MAX) })} />
            </Field>
            <div className="flex flex-wrap gap-5">
              <Checkbox checked={p.popular} onChange={(x) => setPlan(i, { popular: x })}>Most popular</Checkbox>
              <Checkbox checked={p.from} onChange={(x) => setPlan(i, { from: x })}>Show as “From $X”</Checkbox>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

export function PricingConsole({ current, history, siteUrl }: { current: SitePricing; history: SitePricingVersion[]; siteUrl: string }) {
  const router = useRouter();
  const toast = useToast();
  const [c, setC] = useState<SitePricing>(current);
  const [cycle, setCycle] = useState<SiteCycle>('y');
  const [biz, setBiz] = useState<Biz>('events');
  const [pending, start] = useTransition();
  const dirty = JSON.stringify({ ...c, updatedAt: null }) !== JSON.stringify({ ...current, updatedAt: null });

  const setPlan = (i: number, patch: Partial<SitePlan>) => setC((s) => ({ ...s, plans: s.plans.map((p, j) => (j === i ? { ...p, ...patch } : patch.popular ? { ...p, popular: false } : p)) }));
  const setAddon = (i: number, patch: Partial<SitePricing['addons'][number]>) => setC((s) => ({ ...s, addons: s.addons.map((a, j) => (j === i ? { ...a, ...patch } : a)) }));

  const publish = () =>
    start(async () => {
      const clean = (v: SiteVPricing): SiteVPricing => ({ ...v, plans: v.plans.map((p) => ({ ...p, features: p.features.map((f) => f.trim()).filter(Boolean) })) });
      const r = await saveSitePricingAction({ ...c, property: clean(c.property), cars: clean(c.cars), updatedAt: undefined });
      if (!r.ok) { toast(r.error ?? 'Could not save.', 'error'); return; }
      toast(r.message ?? 'Published.');
      router.refresh();
    });

  return (
    <>
      <Topbar
        crumbs={[{ label: 'Platform', href: '/console' }, { label: 'Plans & pricing' }]}
        actions={
          <>
            <Button variant="secondary" icon={<ExternalLink className="size-4" />} onClick={() => window.open(`${siteUrl}/pricing?for=${biz}`, '_blank', 'noopener')} className="max-sm:hidden">View pricing page</Button>
            <Button icon={<Upload className="size-4" />} pending={pending} disabled={!dirty} onClick={publish}>Publish prices</Button>
          </>
        }
      />
      <PageBody wide>
        <PageTitle
          title="Plans & pricing"
          sub="The prices shown on renthatch.org. The pricing page shows one business at a time, the visitor's own. Set a crossed-out price to show a discount. Published prices appear on the website within about two minutes."
        />
        <div className="flex flex-col gap-6">
          <Segmented label="Business" options={BIZ} value={biz} onChange={setBiz} />
          {current.updatedAt
            ? <p className="text-sm text-muted">Last published {when(current.updatedAt)}.</p>
            : <Notice kind="info">Nothing published yet: the website shows its built-in prices, which are loaded below.</Notice>}

          {biz === 'property' && <VEditor v={c.property} label="Property management" cycle={cycle} setCycle={setCycle} onChange={(property) => setC({ ...c, property })} />}
          {biz === 'cars' && <VEditor v={c.cars} label="Car rental" cycle={cycle} setCycle={setCycle} onChange={(cars) => setC({ ...c, cars })} />}
          {biz === 'events' && <>
          <Card className="flex flex-col gap-4 p-5">
            <h2 className="text-base font-semibold">Labels</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Yearly toggle badge" htmlFor="yb" hint="For example “Save up to 20%”. Leave blank to hide it."><Input id="yb" value={c.yearlyBadge} maxLength={40} onChange={(e) => setC({ ...c, yearlyBadge: e.target.value })} /></Field>
              <Field label="Offer ribbon" htmlFor="ol" hint="Shown on every plan that has a crossed-out price, for example “Launch offer”. Optional."><Input id="ol" value={c.offerLabel} maxLength={40} onChange={(e) => setC({ ...c, offerLabel: e.target.value })} /></Field>
            </div>
          </Card>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Plans</h2>
            <Segmented label="Preview billing" options={CYCLES} value={cycle} onChange={setCycle} size="sm" />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            {c.plans.map((p, i) => (
              <Card key={p.id} className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold">{p.name || p.id}</h3>
                  {p.popular && <Pill tone="success">Most popular</Pill>}
                  {p.from && <Pill tone="info">Shown as “From”</Pill>}
                </div>
                <Preview p={p} cycle={cycle} offer={c.offerLabel} />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Plan name" htmlFor={`${p.id}-n`}><Input id={`${p.id}-n`} value={p.name} maxLength={40} onChange={(e) => setPlan(i, { name: e.target.value })} /></Field>
                  <Field label="Who it is for" htmlFor={`${p.id}-w`}><Input id={`${p.id}-w`} value={p.who} maxLength={200} onChange={(e) => setPlan(i, { who: e.target.value })} /></Field>
                </div>
                <PriceFields id={`${p.id}-y`} label="Yearly (per month)" p={p.y} onChange={(y) => setPlan(i, { y })} />
                <PriceFields id={`${p.id}-m`} label="Monthly" p={p.m} onChange={(m) => setPlan(i, { m })} />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Users (comparison table)" htmlFor={`${p.id}-u`}><Input id={`${p.id}-u`} value={p.users} maxLength={80} onChange={(e) => setPlan(i, { users: e.target.value })} /></Field>
                  <Field label="Locations (comparison table)" htmlFor={`${p.id}-l`} hint="Any text. {price} shows the Extra Location price, yearly or monthly."><Input id={`${p.id}-l`} value={p.locations} maxLength={80} onChange={(e) => setPlan(i, { locations: e.target.value })} /></Field>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <Field label="Estimator: max users" htmlFor={`${p.id}-mu`} hint="Number. Blank = no limit"><Num id={`${p.id}-mu`} prefix="" nullable value={p.maxUsers} onChange={(v) => setPlan(i, { maxUsers: v })} /></Field>
                  <Field label="Estimator: max locations" htmlFor={`${p.id}-ml`} hint="Number. Blank = no limit"><Num id={`${p.id}-ml`} prefix="" nullable value={p.maxLocations} onChange={(v) => setPlan(i, { maxLocations: v })} /></Field>
                  <Field label="Estimator: locations included" htmlFor={`${p.id}-il`} hint="Number, for the price sum"><Num id={`${p.id}-il`} prefix="" value={p.includedLocations} onChange={(v) => setPlan(i, { includedLocations: Math.max(1, v ?? 1) })} /></Field>
                </div>
                <div className="flex flex-wrap gap-5">
                  <Checkbox checked={p.popular} onChange={(v) => setPlan(i, { popular: v })}>Most popular</Checkbox>
                  <Checkbox checked={p.from} onChange={(v) => setPlan(i, { from: v })}>Show as “From $X”</Checkbox>
                </div>
              </Card>
            ))}
          </div>

          <h2 className="text-lg font-semibold">Add-ons</h2>
          <div className="grid gap-4 xl:grid-cols-2">
            {c.addons.map((a, i) => (
              <Card key={a.id} className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-semibold">{a.name}</h3><Pill>{UNIT[a.unit]}</Pill></div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Name" htmlFor={`${a.id}-n`}><Input id={`${a.id}-n`} value={a.name} maxLength={60} onChange={(e) => setAddon(i, { name: e.target.value })} /></Field>
                  <Field label="Available on" htmlFor={`${a.id}-o`}><Input id={`${a.id}-o`} value={a.on} maxLength={60} onChange={(e) => setAddon(i, { on: e.target.value })} /></Field>
                </div>
                <Field label="What it does" htmlFor={`${a.id}-w`}><Input id={`${a.id}-w`} value={a.what} maxLength={200} onChange={(e) => setAddon(i, { what: e.target.value })} /></Field>
                <PriceFields id={`${a.id}-y`} label="Yearly" p={a.y} onChange={(y) => setAddon(i, { y })} />
                <PriceFields id={`${a.id}-m`} label="Monthly" p={a.m} onChange={(m) => setAddon(i, { m })} />
              </Card>
            ))}
          </div>
          </>}

          <div className="flex flex-wrap gap-3">
            <Button icon={<Upload className="size-4" />} pending={pending} disabled={!dirty} onClick={publish}>Publish prices</Button>
            <Button variant="secondary" disabled={!dirty || pending} onClick={() => setC(current)}>Discard changes</Button>
            <Button variant="secondary" icon={<RotateCcw className="size-4" />} disabled={pending} onClick={() => setC({ ...DEFAULT_SITE_PRICING, updatedAt: current.updatedAt })}>Load the original v7 prices (all businesses)</Button>
          </div>

          <Card className="flex flex-col gap-3 p-5">
            <h2 className="text-base font-semibold">History</h2>
            {history.length === 0 ? <p className="text-sm text-muted">No saves yet.</p> : (
              <ul className="flex flex-col divide-y divide-[var(--color-border-subtle,#e5e7eb)]">
                {history.map((h) => (
                  <li key={h.at} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
                    <span>
                      <strong>{when(h.at)}</strong> · {h.adminName ?? 'Platform admin'} ·{' '}
                      <span className="text-muted">{h.config.plans.map((p) => `${p.name} ${usd(p.y.pay)}/${usd(p.m.pay)}`).join(', ')}</span>
                    </span>
                    <Button variant="secondary" size="sm" disabled={pending} onClick={() => { setC({ ...h.config, updatedAt: current.updatedAt }); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Load into form</Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </PageBody>
    </>
  );
}
