'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { useState, useTransition, type FormEvent } from 'react';
import { Button, Card, Drawer, EmptyState, Field, Input, LinkButton, PageTitle, Pill, Select, useToast, type Tone } from '@/components/kit';
import { createModelAction, createVehicleAction, setVehicleStatusAction } from '@/server/actions/cars';

type ClassCard = { id: string; code: string; name: string; example: string | null; bookedAs: string; vehicles: number; available: number };
type Vehicle = { id: string; plate: string; plateEmirate: string | null; status: string; ownership: string; odometerKm: number; year: number | null; colour: string | null; classCode: string; className: string; make: string; model: string; location: string };
type Opt = { id: string; label: string };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  available: { label: 'Available', tone: 'success' },
  maintenance: { label: 'Maintenance', tone: 'warning' },
  out_of_service: { label: 'Out of service', tone: 'danger' },
  retired: { label: 'Retired', tone: 'neutral' },
};
const OWNERSHIP: Record<string, string> = { owned: 'Owned', leased: 'Leased', investor: 'Investor', hired_in: 'Hired in' };
const BOOKED_AS: Record<string, string> = { class: 'Booked as class (“or similar”)', model: 'Guaranteed model', vehicle: 'Specific car' };

export function FleetView({
  slug, canManage, classes, models, locations, vehicles, next, filters,
}: {
  slug: string;
  canManage: boolean;
  classes: ClassCard[];
  models: (Opt & { classId: string })[];
  locations: Opt[];
  vehicles: Vehicle[];
  next: string | null;
  filters: { q: string; status: string; classId: string; paged: boolean };
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [drawer, setDrawer] = useState<'vehicle' | 'model' | null>(null);
  const [q, setQ] = useState(filters.q);
  const [v, setV] = useState({ modelId: models[0]?.id ?? '', homeLocationId: locations[0]?.id ?? '', plate: '', plateEmirate: '', vin: '', colour: '', year: '', odometerKm: '', ownership: 'owned', ownerName: '', investorSharePct: '', monthlyCost: '', purchaseCost: '' });
  const [m, setM] = useState({ classId: classes[0]?.id ?? '', make: '', model: '', seats: '5', transmission: 'automatic', fuel: 'petrol' });

  const href = (patch: Partial<{ q: string; status: string; class: string; after: string }>) => {
    const p = new URLSearchParams();
    const merged = { q: filters.q, status: filters.status, class: filters.classId, ...patch };
    for (const [k, val] of Object.entries(merged)) if (val) p.set(k, val);
    const s = p.toString();
    return `/${slug}/fleet${s ? `?${s}` : ''}`;
  };

  const search = (e: FormEvent) => {
    e.preventDefault();
    router.push(href({ q, after: '' }));
  };

  const addVehicle = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await createVehicleAction(slug, v as never);
      if (!r.ok) return toast(r.error, 'error');
      toast(r.message ?? 'Added');
      setDrawer(null);
      setV((x) => ({ ...x, plate: '', vin: '', colour: '', year: '', odometerKm: '' }));
      router.refresh();
    });
  };

  const addModel = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await createModelAction(slug, { ...m, seats: Number(m.seats) || 5 } as never);
      if (!r.ok) return toast(r.error, 'error');
      toast(r.message ?? 'Added');
      setDrawer(null);
      setM((x) => ({ ...x, make: '', model: '' }));
      router.refresh();
    });
  };

  const changeStatus = (id: string, status: string) =>
    start(async () => {
      const r = await setVehicleStatusAction(slug, id, status as never);
      if (!r.ok) return toast(r.error, 'error');
      router.refresh();
    });

  return (
    <main id="main" className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-[var(--gutter)] py-6">
      <PageTitle
        title="Fleet"
        sub="Classes, models and every car, with who owns it and what it costs."
        actions={
          canManage ? (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setDrawer('model')}>Add model</Button>
              <Button icon={<Plus className="size-4" />} onClick={() => setDrawer('vehicle')} disabled={!models.length}>Add car</Button>
            </div>
          ) : undefined
        }
      />

      {classes.length === 0 ? (
        <EmptyState title="No classes yet" sub="Apply a preset in Settings › Car rental to start with classes, rates and rules." action={<LinkButton href={`/${slug}/settings/cars`}>Open car rental settings</LinkButton>} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {classes.map((c) => (
            <li key={c.id}>
              <Link href={href({ class: filters.classId === c.id ? '' : c.id, after: '' })} aria-pressed={filters.classId === c.id} className={`lift flex h-full flex-col gap-1 rounded-[var(--radius-card)] border bg-surface p-4 ${filters.classId === c.id ? 'border-accent' : 'border-subtle'}`}>
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-fg">{c.name}</span>
                  <span className="mono text-[12px] text-fg-3">{c.code}</span>
                </span>
                <span className="text-sm text-fg-2">{c.example ?? '—'}</span>
                <span className="text-[13px] text-fg-3">{BOOKED_AS[c.bookedAs]}</span>
                <span className="mt-1 text-sm text-fg"><strong>{c.available}</strong> available of {c.vehicles} car{c.vehicles === 1 ? '' : 's'}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-subtle p-4">
          <form onSubmit={search} className="flex min-w-[220px] flex-1 gap-2" role="search">
            <Input aria-label="Search the fleet" placeholder="Plate, VIN, make or model" value={q} onChange={(e) => setQ(e.target.value)} type="search" />
            <Button type="submit" variant="secondary">Search</Button>
          </form>
          <Select aria-label="Status" value={filters.status} onChange={(e) => router.push(href({ status: e.target.value, after: '' }))} className="w-44">
            <option value="">All statuses</option>
            {Object.entries(STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </Select>
        </div>
        {vehicles.length === 0 ? (
          <div className="p-8 text-center text-sm text-fg-2">{filters.q || filters.status || filters.classId ? 'No car matches.' : 'No cars yet. Add a model, then add your cars.'}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-sunken text-[12px] uppercase tracking-wide text-fg-2">
                <tr>
                  <th scope="col" className="px-4 py-2 text-start">Plate</th>
                  <th scope="col" className="px-4 py-2 text-start">Car</th>
                  <th scope="col" className="px-4 py-2 text-start">Class</th>
                  <th scope="col" className="px-4 py-2 text-start">Branch</th>
                  <th scope="col" className="px-4 py-2 text-start">Ownership</th>
                  <th scope="col" className="px-4 py-2 text-end">Odometer</th>
                  <th scope="col" className="px-4 py-2 text-start">Status</th>
                </tr>
              </thead>
              <tbody>
                {vehicles.map((x) => (
                  <tr key={x.id} className="border-t border-subtle">
                    <td className="mono whitespace-nowrap px-4 py-2 font-semibold text-fg">{x.plate}{x.plateEmirate && <span className="ms-1 text-[12px] font-normal text-fg-3">{x.plateEmirate}</span>}</td>
                    <td className="px-4 py-2 text-fg">{x.make} {x.model}{x.year ? ` · ${x.year}` : ''}{x.colour ? ` · ${x.colour}` : ''}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-fg-2">{x.className}</td>
                    <td className="px-4 py-2 text-fg-2">{x.location}</td>
                    <td className="px-4 py-2 text-fg-2">{OWNERSHIP[x.ownership]}</td>
                    <td className="mono whitespace-nowrap px-4 py-2 text-end text-fg-2">{x.odometerKm.toLocaleString()} km</td>
                    <td className="px-4 py-2">
                      {canManage ? (
                        <Select aria-label={`Status of ${x.plate}`} value={x.status} disabled={pending} onChange={(e) => changeStatus(x.id, e.target.value)} className="h-8 w-40 text-[13px]">
                          {Object.entries(STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
                        </Select>
                      ) : (
                        <Pill tone={STATUS[x.status]?.tone ?? 'neutral'}>{STATUS[x.status]?.label ?? x.status}</Pill>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(next || filters.paged) && (
          <div className="flex justify-between border-t border-subtle p-3 text-sm">
            {filters.paged ? <Link href={href({ after: '' })} className="font-semibold text-accent-text hover:underline">← First page</Link> : <span />}
            {next && <Link href={href({ after: next })} className="font-semibold text-accent-text hover:underline">Next page →</Link>}
          </div>
        )}
      </Card>

      <Drawer open={drawer === 'vehicle'} onClose={() => setDrawer(null)} title="Add a car" footer={<Button type="submit" form="add-vehicle" pending={pending}>Add car</Button>}>
        <form id="add-vehicle" onSubmit={addVehicle} className="flex flex-col gap-3">
          <Field label="Model" htmlFor="v-model">
            <Select id="v-model" value={v.modelId} onChange={(e) => setV({ ...v, modelId: e.target.value })}>
              {models.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Plate" htmlFor="v-plate"><Input id="v-plate" required value={v.plate} onChange={(e) => setV({ ...v, plate: e.target.value })} /></Field>
            <Field label="Emirate / state" htmlFor="v-em" optional><Input id="v-em" value={v.plateEmirate} onChange={(e) => setV({ ...v, plateEmirate: e.target.value })} /></Field>
          </div>
          <Field label="Home branch" htmlFor="v-loc">
            <Select id="v-loc" value={v.homeLocationId} onChange={(e) => setV({ ...v, homeLocationId: e.target.value })}>
              {locations.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label="VIN" htmlFor="v-vin" optional><Input id="v-vin" mono value={v.vin} maxLength={17} onChange={(e) => setV({ ...v, vin: e.target.value })} /></Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Colour" htmlFor="v-col" optional><Input id="v-col" value={v.colour} onChange={(e) => setV({ ...v, colour: e.target.value })} /></Field>
            <Field label="Year" htmlFor="v-year" optional><Input id="v-year" inputMode="numeric" value={v.year} onChange={(e) => setV({ ...v, year: e.target.value })} /></Field>
            <Field label="Odometer km" htmlFor="v-odo" optional><Input id="v-odo" inputMode="numeric" value={v.odometerKm} onChange={(e) => setV({ ...v, odometerKm: e.target.value })} /></Field>
          </div>
          <Field label="Ownership" htmlFor="v-own">
            <Select id="v-own" value={v.ownership} onChange={(e) => setV({ ...v, ownership: e.target.value })}>
              {Object.entries(OWNERSHIP).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          {(v.ownership === 'investor' || v.ownership === 'hired_in' || v.ownership === 'leased') && (
            <Field label={v.ownership === 'leased' ? 'Lessor' : 'Owner'} htmlFor="v-owner" optional><Input id="v-owner" value={v.ownerName} onChange={(e) => setV({ ...v, ownerName: e.target.value })} /></Field>
          )}
          {v.ownership === 'investor' && (
            <Field label="Owner’s revenue share %" htmlFor="v-share"><Input id="v-share" inputMode="decimal" value={v.investorSharePct} onChange={(e) => setV({ ...v, investorSharePct: e.target.value })} /></Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Monthly cost" htmlFor="v-mc" optional hint="Lease, finance or hire-in"><Input id="v-mc" inputMode="decimal" value={v.monthlyCost} onChange={(e) => setV({ ...v, monthlyCost: e.target.value })} /></Field>
            <Field label="Purchase cost" htmlFor="v-pc" optional><Input id="v-pc" inputMode="decimal" value={v.purchaseCost} onChange={(e) => setV({ ...v, purchaseCost: e.target.value })} /></Field>
          </div>
        </form>
      </Drawer>

      <Drawer open={drawer === 'model'} onClose={() => setDrawer(null)} title="Add a model" footer={<Button type="submit" form="add-model" pending={pending}>Add model</Button>}>
        <form id="add-model" onSubmit={addModel} className="flex flex-col gap-3">
          <Field label="Class" htmlFor="m-class">
            <Select id="m-class" value={m.classId} onChange={(e) => setM({ ...m, classId: e.target.value })}>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Make" htmlFor="m-make"><Input id="m-make" required value={m.make} onChange={(e) => setM({ ...m, make: e.target.value })} /></Field>
            <Field label="Model" htmlFor="m-model"><Input id="m-model" required value={m.model} onChange={(e) => setM({ ...m, model: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Seats" htmlFor="m-seats"><Input id="m-seats" inputMode="numeric" value={m.seats} onChange={(e) => setM({ ...m, seats: e.target.value })} /></Field>
            <Field label="Gearbox" htmlFor="m-tr">
              <Select id="m-tr" value={m.transmission} onChange={(e) => setM({ ...m, transmission: e.target.value })}><option value="automatic">Automatic</option><option value="manual">Manual</option></Select>
            </Field>
            <Field label="Fuel" htmlFor="m-fuel">
              <Select id="m-fuel" value={m.fuel} onChange={(e) => setM({ ...m, fuel: e.target.value })}>
                <option value="petrol">Petrol</option><option value="diesel">Diesel</option><option value="hybrid">Hybrid</option><option value="electric">Electric</option>
              </Select>
            </Field>
          </div>
        </form>
      </Drawer>
    </main>
  );
}
