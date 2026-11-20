import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getVehicle, listClasses } from '@rental/cars/server';
import { money, toMajorString } from '@rental/kernel';
import { listLocations } from '@rental/db';
import { PageTitle, Pill } from '@/components/kit';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import type { VehicleFormValues } from '../../vehicle-form';
import { VehicleEditor } from './vehicle-editor';
import { CarPhotos } from './car-photos';
import { CarPicture } from '@/components/car-art';

export const metadata = { title: 'Car' };

const STATUS: Record<string, string> = { available: 'Available', maintenance: 'Maintenance', out_of_service: 'Out of service', retired: 'Retired' };

export default async function VehiclePage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'orders.view');
  if (!ctx.tenant.verticals.includes('cars') || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const car = await getVehicle(db, ctx.tenant.id, id).catch(() => null);
  if (!car) notFound();
  const [classes, locations] = await Promise.all([listClasses(db, ctx.tenant.id), listLocations(db, ctx.tenant.id)]);
  const cur = ctx.tenant.currency;
  const mj = (n: number | null) => (n == null ? '' : toMajorString(money(n, cur)));
  const s = (x: unknown) => (x == null ? '' : String(x));
  const values: VehicleFormValues = {
    make: car.make, model: car.model, classId: car.classId, year: s(car.year), bodyType: s(car.bodyType), colour: s(car.colour), seats: s(car.seats), doors: s(car.doors),
    transmission: s(car.transmission), fuel: s(car.fuel), vin: s(car.vin), engineNumber: s(car.engineNumber), plateCode: s(car.plateCode), plate: car.plate,
    plateEmirate: s(car.plateEmirate), plateCategory: car.plateCategory, registrationNumber: s(car.registrationNumber), registrationExpiry: s(car.registrationExpiry),
    insuranceCompany: s(car.insuranceCompany), insurancePolicy: s(car.insurancePolicy), insuranceExpiry: s(car.insuranceExpiry), ownership: car.ownership, ownerName: s(car.ownerName),
    investorSharePct: car.investorShareBp == null ? '' : String(car.investorShareBp / 100), monthlyCost: mj(car.monthlyCost), purchaseCost: mj(car.purchaseCost),
    purchasedOn: s(car.purchasedOn), homeLocationId: car.homeLocationId, odometerKm: s(car.odometerKm), salikTag: s(car.salikTag), gpsDeviceId: s(car.gpsDeviceId), notes: s(car.notes),
  };
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const warn = (label: string, d: string | null) => (d && d <= soon ? `${label} ${d < today ? 'expired on' : 'expires on'} ${d}` : null);
  const warnings = [warn('Registration', car.registrationExpiry), warn('Insurance', car.insuranceExpiry)].filter(Boolean) as string[];
  return (
    <main id="main" className="mx-auto flex w-full max-w-[900px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle
        eyebrow={<Link href={`/${slug}/fleet`} className="hover:underline">Fleet</Link>}
        title={`${car.make} ${car.model}${car.year ? ` ${car.year}` : ''}`}
        sub={`${[car.plateCode, car.plate].filter(Boolean).join(' ')}${car.plateEmirate ? ` · ${car.plateEmirate}` : ''} · ${car.className}`}
        actions={<Pill tone={car.status === 'available' ? 'success' : car.status === 'maintenance' ? 'warning' : car.status === 'retired' ? 'neutral' : 'danger'}>{STATUS[car.status] ?? car.status}</Pill>}
      />
      {warnings.length > 0 && (
        <div role="status" className="rounded-[var(--radius-card)] bg-warning-bg p-4 text-sm font-semibold text-warning-fg">{warnings.join(' · ')}</div>
      )}
      <CarPicture tenantId={ctx.tenant.id} photos={car.photos} modelPhoto={car.modelPhoto} body={car.bodyType} make={car.make} model={car.model} colour={car.colour} alt={`${car.make} ${car.model}`} className="aspect-[16/7] w-full rounded-[var(--radius-card)]" />
      <CarPhotos slug={slug} tenantId={ctx.tenant.id} vehicleId={car.id} photos={car.photos} modelPhoto={car.modelPhoto} modelLabel={`${car.make} ${car.model}`} canEdit={ctx.can('catalog.manage') && !ctx.readOnly} />
      <VehicleEditor
        slug={slug}
        id={car.id}
        initial={values}
        canEdit={ctx.can('catalog.manage') && !ctx.readOnly}
        classes={classes.map((c) => ({ id: c.id, label: c.name, code: c.code }))}
        locations={locations.filter((l) => l.isActive).map((l) => ({ id: l.id, label: l.name }))}
        currency={cur}
      />
    </main>
  );
}
