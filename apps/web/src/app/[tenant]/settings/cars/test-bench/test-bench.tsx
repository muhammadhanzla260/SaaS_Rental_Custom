'use client';

import Link from 'next/link';
import { Plus, Trash2 } from 'lucide-react';
import { useState, useTransition } from 'react';
import { wallTimeToUtc } from '@rental/core';
import { Button, Card, CardHeader, Field, Input, Notice, PageTitle, Pill, Select, useToast } from '@/components/kit';
import { testBenchAction, type BenchResult } from '@/server/actions/cars';

type Opt = { id: string; label: string };
type Driver = { age: string; resident: boolean; licenceCountry: string };

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

export function TestBench({ slug, timezone, classes, locations, extras, protection }: { slug: string; timezone: string; classes: Opt[]; locations: Opt[]; extras: { code: string; label: string }[]; protection: { code: string; label: string }[] }) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const [classId, setClassId] = useState(classes[0]?.id ?? '');
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [pickupDate, setPickupDate] = useState(plusDays(today(), 7));
  const [pickupTime, setPickupTime] = useState('10:00');
  const [returnDate, setReturnDate] = useState(plusDays(today(), 10));
  const [returnTime, setReturnTime] = useState('10:00');
  const [pickupKind, setPickupKind] = useState<'branch' | 'delivery' | 'airport'>('branch');
  const [stage, setStage] = useState<'search' | 'confirm' | 'handover'>('confirm');
  const [drivers, setDrivers] = useState<Driver[]>([{ age: '30', resident: true, licenceCountry: 'AE' }]);
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [prot, setProt] = useState('');
  const [discount, setDiscount] = useState('');
  const [result, setResult] = useState<BenchResult | null>(null);

  const setDriver = (i: number, patch: Partial<Driver>) => setDrivers((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));

  const runBench = () =>
    start(async () => {
      const r = await testBenchAction(slug, {
        classId,
        locationId,
        pickupAt: wallTimeToUtc(pickupDate, pickupTime, timezone).toISOString(),
        returnAt: wallTimeToUtc(returnDate, returnTime, timezone).toISOString(),
        pickupKind,
        stage,
        drivers: drivers.map((d, i) => ({ age: Number(d.age), primary: i === 0, resident: d.resident, licenceCountry: d.licenceCountry })),
        extras: Object.entries(chosen).filter(([, q]) => q > 0).map(([code, quantity]) => ({ code, quantity })),
        protection: prot || null,
        discountBp: discount ? Math.round(Number(discount) * 100) : 0,
      });
      if (!r.ok) {
        setResult(null);
        return toast(r.error, 'error');
      }
      setResult(r.data!);
    });

  const decisionTone = result?.decision === 'deny' ? 'danger' : result?.decision === 'approval' ? 'warning' : 'success';

  return (
    <main id="main" className="mx-auto flex w-full max-w-[1100px] flex-col gap-6 px-[var(--gutter)] py-6">
      <PageTitle
        eyebrow={<Link href={`/${slug}/settings/cars`} className="hover:underline">Car rental settings</Link>}
        title="Rule test bench"
        sub="Describe a sample booking and see the price, every rule that fires, the documents each gate needs, and where each setting comes from. Nothing is saved."
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="flex flex-col gap-4 p-5">
          <CardHeader title="Sample booking" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Class" htmlFor="tb-class">
              <Select id="tb-class" value={classId} onChange={(e) => setClassId(e.target.value)}>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </Select>
            </Field>
            <Field label="Branch" htmlFor="tb-branch">
              <Select id="tb-branch" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </Select>
            </Field>
            <Field label="Pickup" htmlFor="tb-pd" className="sm:col-span-2">
              <div className="flex gap-2">
                <Input id="tb-pd" type="date" value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
                <Input aria-label="Pickup time" type="time" value={pickupTime} onChange={(e) => setPickupTime(e.target.value)} className="w-36" />
              </div>
            </Field>
            <Field label="Return" htmlFor="tb-rd" className="sm:col-span-2">
              <div className="flex gap-2">
                <Input id="tb-rd" type="date" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
                <Input aria-label="Return time" type="time" value={returnTime} onChange={(e) => setReturnTime(e.target.value)} className="w-36" />
              </div>
            </Field>
            <Field label="Hand-over at" htmlFor="tb-kind">
              <Select id="tb-kind" value={pickupKind} onChange={(e) => setPickupKind(e.target.value as never)}>
                <option value="branch">Branch</option>
                <option value="delivery">Delivery</option>
                <option value="airport">Airport</option>
              </Select>
            </Field>
            <Field label="Check at" htmlFor="tb-stage">
              <Select id="tb-stage" value={stage} onChange={(e) => setStage(e.target.value as never)}>
                <option value="search">Search</option>
                <option value="confirm">Confirm</option>
                <option value="handover">Hand-over</option>
              </Select>
            </Field>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-[13px] font-semibold text-fg">Drivers</legend>
            {drivers.map((d, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] bg-sunken p-2">
                <span className="w-20 text-[13px] font-semibold text-fg-2">{i === 0 ? 'Main' : `Extra ${i}`}</span>
                <Input aria-label={`Driver ${i + 1} age`} inputMode="numeric" value={d.age} onChange={(e) => setDriver(i, { age: e.target.value })} className="w-16" />
                <Select aria-label={`Driver ${i + 1} residency`} value={d.resident ? 'yes' : 'no'} onChange={(e) => setDriver(i, { resident: e.target.value === 'yes' })} className="w-32">
                  <option value="yes">Resident</option>
                  <option value="no">Visitor</option>
                </Select>
                <Input aria-label={`Driver ${i + 1} licence country`} value={d.licenceCountry} maxLength={2} onChange={(e) => setDriver(i, { licenceCountry: e.target.value.toUpperCase() })} className="w-16" />
                {i > 0 && (
                  <button type="button" aria-label={`Remove driver ${i + 1}`} onClick={() => setDrivers((ds) => ds.filter((_, j) => j !== i))} className="ms-auto grid size-8 place-items-center rounded-lg text-fg-2 hover:bg-surface">
                    <Trash2 className="size-4" />
                  </button>
                )}
              </div>
            ))}
            {drivers.length < 6 && (
              <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} className="self-start" onClick={() => setDrivers((ds) => [...ds, { age: '30', resident: true, licenceCountry: 'AE' }])}>
                Add a driver
              </Button>
            )}
          </fieldset>

          {extras.length > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-[13px] font-semibold text-fg">Extras</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {extras.map((e) => (
                  <label key={e.code} className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-subtle px-3 py-2 text-sm">
                    <span>{e.label}</span>
                    <Input aria-label={`${e.label} quantity`} inputMode="numeric" value={String(chosen[e.code] ?? 0)} onChange={(ev) => setChosen((c) => ({ ...c, [e.code]: Math.max(0, Math.min(10, Number(ev.target.value) || 0)) }))} className="w-14 text-center" />
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Protection" htmlFor="tb-prot">
              <Select id="tb-prot" value={prot} onChange={(e) => setProt(e.target.value)}>
                <option value="">None</option>
                {protection.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
              </Select>
            </Field>
            <Field label="Discount %" htmlFor="tb-disc" optional>
              <Input id="tb-disc" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
            </Field>
          </div>
          <Button onClick={runBench} pending={pending} disabled={!classId || !locationId}>Check this booking</Button>
        </Card>

        <div className="flex flex-col gap-4" aria-live="polite">
          {!result && <Notice kind="info">Fill in a sample booking and check it. The result uses the published settings and rules, exactly as a real booking would.</Notice>}
          {result && (
            <>
              <Card className="flex flex-col gap-3 p-5" data-testid="bench-result">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-fg">{result.className} · {result.days} day{result.days === 1 ? '' : 's'}{result.lateHours ? ` + ${result.lateHours} h late` : ''}</h2>
                  <Pill tone={decisionTone}>{result.decision === 'deny' ? 'Not allowed' : result.decision === 'approval' ? 'Needs approval' : 'Allowed'}</Pill>
                </div>
                <p className="text-[13px] text-fg-2">Priced as {result.blocks} · {result.includedKm === null ? 'unlimited km' : `${result.includedKm.toLocaleString()} km included`}</p>
                <table className="w-full text-sm">
                  <tbody>
                    {result.lines.map((l, i) => (
                      <tr key={i} className="border-b border-subtle last:border-0">
                        <td className="py-1.5 text-fg">{l.label}</td>
                        <td className="mono py-1.5 text-end text-fg">{l.amount}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td className="pt-2 text-fg-2">VAT {result.taxInclusive ? '(included)' : ''}</td><td className="mono pt-2 text-end text-fg-2">{result.tax}</td></tr>
                    <tr><td className="pt-1 text-base font-semibold text-fg">Total</td><td className="mono pt-1 text-end text-base font-semibold text-fg" data-testid="bench-total">{result.total}</td></tr>
                    <tr><td className="pt-1 text-fg-2">Deposit (held, not charged)</td><td className="mono pt-1 text-end text-fg-2">{result.deposit}</td></tr>
                  </tfoot>
                </table>
              </Card>

              {(result.denies.length > 0 || result.approvals.length > 0 || result.warnings.length > 0) && (
                <Card className="flex flex-col gap-2 p-5">
                  <CardHeader title="Decision" />
                  {result.denies.map((d, i) => <Notice key={`d${i}`} kind="danger">{d}</Notice>)}
                  {result.approvals.map((a, i) => <Notice key={`a${i}`} kind="warning">{a}</Notice>)}
                  {result.warnings.map((w, i) => <Notice key={`w${i}`} kind="info">{w}</Notice>)}
                </Card>
              )}

              <Card className="flex flex-col gap-2 p-5">
                <CardHeader title="Documents needed" />
                {result.requirements.length === 0 ? (
                  <p className="text-sm text-fg-2">No document rule applies.</p>
                ) : (
                  <ul className="flex flex-col gap-1 text-sm" data-testid="bench-docs">
                    {result.requirements.map((r, i) => (
                      <li key={i} className="flex justify-between gap-2"><span>{r.who}: {r.label}</span><span className="text-fg-2">{r.by}</span></li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card className="flex flex-col gap-2 p-5">
                <CardHeader title="Where the settings came from" />
                <ul className="flex flex-col gap-1 text-sm">
                  {result.provenance.map((p) => (
                    <li key={p.key} className="flex justify-between gap-3"><span className="text-fg">{p.label}</span><span className="text-end"><span className="mono">{p.value}</span> <span className="text-fg-3">· {p.source}</span></span></li>
                  ))}
                </ul>
                <p className="mt-2 text-[12px] text-fg-3">
                  Rules fired: {result.fired.length ? result.fired.join(', ') : 'none'} · Terms fingerprint {result.snapshotHash}
                  {result.unknownFacts.length > 0 && ` · Not known yet: ${result.unknownFacts.join(', ')}`}
                </p>
              </Card>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
