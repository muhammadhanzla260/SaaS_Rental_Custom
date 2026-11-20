'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { useState, useTransition, type FormEvent } from 'react';
import { Button, Card, Drawer, EmptyState, Field, Input, LinkButton, PageTitle, Pill, Select, useToast, type Tone } from '@/components/kit';
import { createVehicleAction, setVehicleStatusAction } from '@/server/actions/cars';
import { emptyVehicle, VehicleFields, type VehicleFormValues } from './vehicle-form';
import { CarPicture } from '@/components/car-art';

type ClassCard = { id: string; code: string; name: string; example: string | null; bookedAs: string; vehicles: number; available: number };
type Vehicle = { id: string; plate: string; plateEmirate: string | null; status: string; ownership: string; odometerKm: number; year: number | null; colour: string | null; classCode: string; className: string; make: string; model: string; location: string; bodyType?: string | null; photos?: string[]; modelPhoto?: string | null };
type Opt = { id: string; label: string };
/** A class page (QA follow-up): one class, its figures and prices, and only its cars. */
export type ClassFocus = { id: string; code: string; name: string; example: string | null; bookedAs: string; vehicles: number; available: number; onRent: number; offRoad: number; rates: { label: string; value: string }[] };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  available: { label: 'Available', tone: 'success' },
  maintenance: { label: 'Maintenance', tone: 'warning' },
  out_of_service: { label: 'Out of service', tone: 'danger' },
  retired: { label: 'Retired', tone: 'neutral' },
};
const OWNERSHIP: Record<string, string> = { owned: 'Owned', leased: 'Leased', investor: 'Investor', hired_in: 'Hired in' };
const BOOKED_AS: Record<string, string> = { class: 'Booked as class (“or similar”)', model: 'Guaranteed model', vehicle: 'Specific car' };

export function FleetView({
  slug, tenantId, canManage, classes, models, locations, vehicles, next, filters, currency, emirate, expiring, focus = null,
}: {
  tenantId: string;
  focus?: ClassFocus | null;
  slug: string;
  canManage: boolean;
  currency: string;
  emirate: string;
  expiring: { id: string; label: string; what: string }[];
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
  const [drawer, setDrawer] = useState<'vehicle' | null>(null);
  const [q, setQ] = useState(filters.q);
  const [v, setV] = useState<VehicleFormValues>(() => emptyVehicle(focus?.id ?? classes[0]?.id ?? '', locations[0]?.id ?? '', emirate));

  const base = focus ? `/${slug}/fleet/classes/${focus.id}` : `/${slug}/fleet`;
  const href = (patch: Partial<{ q: string; status: string; class: string; after: string }>) => {
    const p = new URLSearchParams();
    const merged = { q: filters.q, status: filters.status, class: focus ? '' : filters.classId, ...patch };
    for (const [k, val] of Object.entries(merged)) if (val) p.set(k, val);
    const s = p.toString();
    return `${base}${s ? `?${s}` : ''}`;
  };

  const search = (e: FormEvent) => {
    e.preventDefault();
    router.push(href({ q, after: '' }));
  };

  const addVehicle = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await createVehicleAction(slug, v);
      if (!r.ok) return toast(r.error, 'error');
      toast(r.message ?? 'Added');
      setDrawer(null);
      // Keep make, model, class and branch for the next car of the same kind; clear what is unique.
      setV((x) => ({ ...x, plate: '', plateCode: '', vin: '', engineNumber: '', registrationNumber: '', colour: '', odometerKm: '', salikTag: '', gpsDeviceId: '', notes: '' }));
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
        eyebrow={focus ? <Link href={`/${slug}/fleet`} className="hover:underline">Fleet</Link> : undefined}
        title={focus ? focus.name : 'Fleet'}
        sub={focus ? `${focus.example ?? focus.code} · ${BOOKED_AS[focus.bookedAs] ?? ''}` : 'Pick a class to see its cars, or search every car below.'}
        actions={
          canManage ? (
            <Button icon={<Plus className="size-4" />} onClick={() => setDrawer('vehicle')} disabled={!classes.length}>Add car</Button>
          ) : undefined
        }
      />

      {expiring.length > 0 && (
        <div role="status" className="rounded-[var(--radius-card)] border border-warning-fg/30 bg-warning-bg p-4 text-sm text-warning-fg" data-testid="expiring">
          <p className="font-semibold">Registration or insurance due within 30 days</p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {expiring.map((x) => <li key={x.id}><Link href={`/${slug}/fleet/vehicles/${x.id}`} className="underline underline-offset-2">{x.label}</Link> · {x.what}</li>)}
          </ul>
        </div>
      )}

      {focus ? (
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="class-summary">
          {[
            ['Cars in this class', focus.vehicles],
            ['Available', focus.available],
            ['On rent now', focus.onRent],
            ['Off the road', focus.offRoad],
          ].map(([label, n]) => (
            <Card key={label as string} className="p-4">
              <p className="text-[13px] text-fg-2">{label}</p>
              <p className="mt-1 text-2xl font-bold text-fg">{n}</p>
            </Card>
          ))}
          {focus.rates.length > 0 && (
            <Card className="flex flex-wrap items-center gap-x-6 gap-y-2 p-4 sm:col-span-2 lg:col-span-4">
              <span className="text-[13px] font-semibold text-fg-2">Prices</span>
              {focus.rates.map((r) => <span key={r.label} className="text-sm text-fg"><span className="text-fg-2">{r.label}</span> <strong className="mono">{r.value}</strong></span>)}
              <Link href={`/${slug}/fleet/rates`} className="ms-auto text-sm font-semibold text-accent-text hover:underline">Change prices →</Link>
            </Card>
          )}
        </section>
      ) : classes.length === 0 ? (
        <EmptyState title="No classes yet" sub="Apply a preset in Settings › Car rental to start with classes, rates and rules." action={<LinkButton href={`/${slug}/settings/cars`}>Open car rental settings</LinkButton>} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {classes.map((c) => (
            <li key={c.id}>
              <Link href={`/${slug}/fleet/classes/${c.id}`} className="lift flex h-full flex-col gap-1 rounded-[var(--radius-card)] border border-subtle bg-surface p-4 hover:border-accent" data-testid={`class-${c.code}`}>
                <CarPicture tenantId={tenantId} classCode={c.code} example={c.example} alt={c.name} className="mb-2 h-28 w-full" />
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-fg">{c.name}</span>
                  <span className="mono text-[12px] text-fg-3">{c.code}</span>
                </span>
                <span className="text-sm text-fg-2">{c.example ?? '—'}</span>
                <span className="text-[13px] text-fg-3">{BOOKED_AS[c.bookedAs]}</span>
                <span className="mt-1 flex items-center justify-between text-sm text-fg"><span><strong>{c.available}</strong> available of {c.vehicles} car{c.vehicles === 1 ? '' : 's'}</span><span className="text-[13px] font-semibold text-accent-text">View cars →</span></span>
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
          <div className="p-8 text-center text-sm text-fg-2">{filters.q || filters.status || (!focus && filters.classId) ? 'No car matches.' : focus ? `No ${focus.name} cars yet. Use Add car to add the first one.` : 'No cars yet. Use Add car: make, model and plate is enough to start.'}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-sunken text-[12px] uppercase tracking-wide text-fg-2">
                <tr>
                  <th scope="col" className="w-20 px-4 py-2 text-start"><span className="sr-only">Photo</span></th>
                  <th scope="col" className="px-4 py-2 text-start">Plate</th>
                  <th scope="col" className="px-4 py-2 text-start">Car</th>
                  {!focus && <th scope="col" className="px-4 py-2 text-start">Class</th>}
                  <th scope="col" className="px-4 py-2 text-start">Branch</th>
                  <th scope="col" className="px-4 py-2 text-start">Ownership</th>
                  <th scope="col" className="px-4 py-2 text-end">Odometer</th>
                  <th scope="col" className="px-4 py-2 text-start">Status</th>
                </tr>
              </thead>
              <tbody>
                {vehicles.map((x) => (
                  <tr key={x.id} className="border-t border-subtle">
                    <td className="px-4 py-1.5"><Link href={`/${slug}/fleet/vehicles/${x.id}`} aria-hidden="true" tabIndex={-1}><CarPicture tenantId={tenantId} photos={x.photos} modelPhoto={x.modelPhoto} body={x.bodyType} make={x.make} model={x.model} classCode={x.classCode} colour={x.colour} alt={`${x.make} ${x.model}`} className="h-10 w-16" /></Link></td>
                    <td className="mono whitespace-nowrap px-4 py-2 font-semibold text-fg"><Link href={`/${slug}/fleet/vehicles/${x.id}`} className="hover:underline">{x.plate}</Link>{x.plateEmirate && <span className="ms-1 text-[12px] font-normal text-fg-3">{x.plateEmirate}</span>}</td>
                    <td className="px-4 py-2 text-fg">{x.make} {x.model}{x.year ? ` · ${x.year}` : ''}{x.colour ? ` · ${x.colour}` : ''}</td>
                    {!focus && <td className="whitespace-nowrap px-4 py-2 text-fg-2">{x.className}</td>}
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

      <Drawer open={drawer === 'vehicle'} onClose={() => setDrawer(null)} title={focus ? `Add a ${focus.name} car` : 'Add a car'} width={640} footer={<Button type="submit" form="add-vehicle" pending={pending}>Add car</Button>}>
        <form id="add-vehicle" onSubmit={addVehicle}>
          <VehicleFields v={v} set={(patch) => setV((x) => ({ ...x, ...patch }))} classes={classes.map((c) => ({ id: c.id, label: c.name, code: c.code }))} locations={locations} currency={currency} />
        </form>
      </Drawer>
    </main>
  );
}
