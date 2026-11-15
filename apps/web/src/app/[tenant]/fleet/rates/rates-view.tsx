'use client';

import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { useState, useTransition, type FormEvent } from 'react';
import { AffixInput, Button, Card, CardHeader, Drawer, Field, Input, PageTitle, Select, useToast } from '@/components/kit';
import { saveExtraAction, saveProtectionAction, saveRatePlanAction } from '@/server/actions/cars';

type PlanEdit = { daily: string; weekly: string; monthly: string; hourly: string; kmPerDay: string; kmPerMonth: string; excessPerKm: string; minDays: string };
type ClassRow = {
  classId: string;
  className: string;
  classCode: string;
  plan: null | { code: string; name: string; show: { daily: string; weekly: string; monthly: string; excess: string; km: string; minDays: number }; edit: PlanEdit };
};
type ExtraEdit = { code: string; label: string; price: string; per: 'day' | 'rental'; capPerUnit: string; stock: string };
type ProtEdit = { code: string; label: string; perDay: string; excess: string };

const EMPTY_PLAN: PlanEdit = { daily: '', weekly: '', monthly: '', hourly: '', kmPerDay: '', kmPerMonth: '', excessPerKm: '', minDays: '1' };

export function RatesView({
  slug, currency, canManage, classes, extras, protection,
}: {
  slug: string;
  currency: string;
  canManage: boolean;
  classes: ClassRow[];
  extras: { code: string; label: string; per: string; price: string; cap: string | null; stock: number | null; edit: ExtraEdit }[];
  protection: { code: string; label: string; perDay: string; excess: string | null; edit: ProtEdit }[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [plan, setPlan] = useState<(PlanEdit & { classId: string; className: string; code: string; name: string }) | null>(null);
  const [extra, setExtra] = useState<ExtraEdit | null>(null);
  const [prot, setProt] = useState<ProtEdit | null>(null);

  const done = (r: { ok: boolean; error?: string; message?: string }, close: () => void) => {
    if (!r.ok) return toast(r.error ?? 'Could not save', 'error');
    toast(r.message ?? 'Saved');
    close();
    router.refresh();
  };

  const money = (id: string, label: string, value: string, onChange: (v: string) => void, opts: { optional?: boolean; hint?: string } = {}) => (
    <Field label={label} htmlFor={id} optional={opts.optional} hint={opts.hint}>
      <AffixInput id={id} prefix={currency} inputMode="decimal" mono value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );

  return (
    <main id="main" className="mx-auto flex w-full max-w-[1100px] flex-col gap-6 px-[var(--gutter)] py-6">
      <PageTitle title="Rates & extras" sub="One rate plan per class: the quote always takes the cheapest mix of monthly, weekly and daily blocks. Prices follow the workspace’s VAT setting." />

      <Card className="overflow-hidden">
        <div className="p-5 pb-3"><CardHeader title="Rate plans" /></div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-sunken text-[12px] uppercase tracking-wide text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2 text-start">Class</th>
                <th scope="col" className="px-4 py-2 text-end">Day</th>
                <th scope="col" className="px-4 py-2 text-end">Week</th>
                <th scope="col" className="px-4 py-2 text-end">Month</th>
                <th scope="col" className="px-4 py-2 text-start">Distance</th>
                <th scope="col" className="px-4 py-2 text-end">Extra km</th>
                <th scope="col" className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {classes.map((c) => (
                <tr key={c.classId} className="border-t border-subtle">
                  <td className="px-4 py-2"><span className="font-semibold text-fg">{c.className}</span> <span className="mono text-[12px] text-fg-3">{c.plan?.code ?? c.classCode}</span></td>
                  <td className="mono px-4 py-2 text-end">{c.plan?.show.daily ?? '—'}</td>
                  <td className="mono px-4 py-2 text-end">{c.plan?.show.weekly ?? '—'}</td>
                  <td className="mono px-4 py-2 text-end">{c.plan?.show.monthly ?? '—'}</td>
                  <td className="px-4 py-2 text-fg-2">{c.plan?.show.km ?? '—'}</td>
                  <td className="mono px-4 py-2 text-end">{c.plan?.show.excess ?? '—'}</td>
                  <td className="px-4 py-2 text-end">
                    {canManage && (
                      <Button size="sm" variant="secondary" onClick={() => setPlan({ ...(c.plan?.edit ?? EMPTY_PLAN), classId: c.classId, className: c.className, code: c.plan?.code ?? `${c.classCode}-STD`, name: c.plan?.name ?? `${c.className} standard` })}>
                        {c.plan ? 'Edit' : 'Set rates'}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <CardHeader title="Extras" actions={canManage ? <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setExtra({ code: '', label: '', price: '', per: 'day', capPerUnit: '', stock: '' })}>Add</Button> : undefined} />
          <ul className="mt-3 divide-y divide-subtle">
            {extras.map((e) => (
              <li key={e.code} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-semibold text-fg">{e.label}</span>
                  <span className="block text-[12px] text-fg-3">{e.cap ? `most ${e.cap}` : 'no cap'}{e.stock != null ? ` · ${e.stock} in stock` : ''}</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="mono">{e.price}{e.per === 'day' ? ' / day' : ' / rental'}</span>
                  {canManage && <Button size="sm" variant="ghost" onClick={() => setExtra(e.edit)}>Edit</Button>}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <CardHeader title="Protection" actions={canManage ? <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setProt({ code: '', label: '', perDay: '', excess: '' })}>Add</Button> : undefined} />
          <ul className="mt-3 divide-y divide-subtle">
            {protection.map((p) => (
              <li key={p.code} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-semibold text-fg">{p.label}</span>
                  <span className="block text-[12px] text-fg-3">{p.excess ? `customer pays up to ${p.excess}` : 'excess not set'}</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="mono">{p.perDay} / day</span>
                  {canManage && <Button size="sm" variant="ghost" onClick={() => setProt(p.edit)}>Edit</Button>}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Drawer open={!!plan} onClose={() => setPlan(null)} title={`Rates · ${plan?.className ?? ''}`} footer={<Button type="submit" form="plan-form" pending={pending}>Save rates</Button>}>
        {plan && (
          <form
            id="plan-form"
            className="flex flex-col gap-3"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              start(async () => done(await saveRatePlanAction(slug, plan), () => setPlan(null)));
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <Field label="Code" htmlFor="p-code"><Input id="p-code" mono value={plan.code} onChange={(e) => setPlan({ ...plan, code: e.target.value })} /></Field>
              <Field label="Name" htmlFor="p-name"><Input id="p-name" value={plan.name} onChange={(e) => setPlan({ ...plan, name: e.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {money('p-daily', 'Per day', plan.daily, (v) => setPlan({ ...plan, daily: v }))}
              {money('p-hourly', 'Late, per hour', plan.hourly, (v) => setPlan({ ...plan, hourly: v }), { optional: true, hint: 'Default: a quarter of a day' })}
              {money('p-weekly', 'Per week', plan.weekly, (v) => setPlan({ ...plan, weekly: v }), { optional: true })}
              {money('p-monthly', 'Per month (30 days)', plan.monthly, (v) => setPlan({ ...plan, monthly: v }), { optional: true })}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Km included per day" htmlFor="p-kmd" optional hint="Blank = unlimited"><Input id="p-kmd" inputMode="numeric" value={plan.kmPerDay} onChange={(e) => setPlan({ ...plan, kmPerDay: e.target.value })} /></Field>
              <Field label="Km included per month" htmlFor="p-kmm" optional><Input id="p-kmm" inputMode="numeric" value={plan.kmPerMonth} onChange={(e) => setPlan({ ...plan, kmPerMonth: e.target.value })} /></Field>
              {money('p-excess', 'Each extra km', plan.excessPerKm, (v) => setPlan({ ...plan, excessPerKm: v }), { optional: true })}
              <Field label="Minimum days" htmlFor="p-min"><Input id="p-min" inputMode="numeric" value={plan.minDays} onChange={(e) => setPlan({ ...plan, minDays: e.target.value })} /></Field>
            </div>
          </form>
        )}
      </Drawer>

      <Drawer open={!!extra} onClose={() => setExtra(null)} title={extra?.code ? `Extra · ${extra.label}` : 'Add an extra'} footer={<Button type="submit" form="extra-form" pending={pending}>Save</Button>}>
        {extra && (
          <form id="extra-form" className="flex flex-col gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); start(async () => done(await saveExtraAction(slug, extra), () => setExtra(null))); }}>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Code" htmlFor="x-code"><Input id="x-code" mono value={extra.code} onChange={(e) => setExtra({ ...extra, code: e.target.value })} /></Field>
              <Field label="Name" htmlFor="x-label"><Input id="x-label" value={extra.label} onChange={(e) => setExtra({ ...extra, label: e.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {money('x-price', 'Price', extra.price, (v) => setExtra({ ...extra, price: v }))}
              <Field label="Charged" htmlFor="x-per">
                <Select id="x-per" value={extra.per} onChange={(e) => setExtra({ ...extra, per: e.target.value as 'day' | 'rental' })}><option value="day">Per day</option><option value="rental">Per rental</option></Select>
              </Field>
              {money('x-cap', 'Most per rental', extra.capPerUnit, (v) => setExtra({ ...extra, capPerUnit: v }), { optional: true })}
              <Field label="In stock" htmlFor="x-stock" optional hint="Blank = not tracked"><Input id="x-stock" inputMode="numeric" value={extra.stock} onChange={(e) => setExtra({ ...extra, stock: e.target.value })} /></Field>
            </div>
          </form>
        )}
      </Drawer>

      <Drawer open={!!prot} onClose={() => setProt(null)} title={prot?.code ? `Protection · ${prot.label}` : 'Add protection'} footer={<Button type="submit" form="prot-form" pending={pending}>Save</Button>}>
        {prot && (
          <form id="prot-form" className="flex flex-col gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); start(async () => done(await saveProtectionAction(slug, prot), () => setProt(null))); }}>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Code" htmlFor="pr-code"><Input id="pr-code" mono value={prot.code} onChange={(e) => setProt({ ...prot, code: e.target.value })} /></Field>
              <Field label="Name" htmlFor="pr-label"><Input id="pr-label" value={prot.label} onChange={(e) => setProt({ ...prot, label: e.target.value })} /></Field>
              {money('pr-day', 'Per day', prot.perDay, (v) => setProt({ ...prot, perDay: v }))}
              {money('pr-excess', 'Customer still pays up to', prot.excess, (v) => setProt({ ...prot, excess: v }), { optional: true })}
            </div>
          </form>
        )}
      </Drawer>
    </main>
  );
}
