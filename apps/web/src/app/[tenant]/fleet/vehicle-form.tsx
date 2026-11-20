'use client';

import { catalogClass, CATALOG_MAKES, findCatalogModel, modelsOf } from '@rental/cars';
import type { ReactNode } from 'react';
import { Field, Input, Select, Textarea } from '@/components/kit';

/** Every field a car rental business keeps about a car. Values are text while editing. */
export type VehicleFormValues = {
  make: string;
  model: string;
  classId: string;
  year: string;
  bodyType: string;
  colour: string;
  seats: string;
  doors: string;
  transmission: string;
  fuel: string;
  vin: string;
  engineNumber: string;
  plateCode: string;
  plate: string;
  plateEmirate: string;
  plateCategory: string;
  registrationNumber: string;
  registrationExpiry: string;
  insuranceCompany: string;
  insurancePolicy: string;
  insuranceExpiry: string;
  ownership: string;
  ownerName: string;
  investorSharePct: string;
  monthlyCost: string;
  purchaseCost: string;
  purchasedOn: string;
  homeLocationId: string;
  odometerKm: string;
  salikTag: string;
  gpsDeviceId: string;
  notes: string;
};

export const emptyVehicle = (classId: string, homeLocationId: string, emirate: string): VehicleFormValues => ({
  make: '', model: '', classId, year: String(new Date().getFullYear()), bodyType: '', colour: '', seats: '5', doors: '4', transmission: 'automatic', fuel: 'petrol',
  vin: '', engineNumber: '', plateCode: '', plate: '', plateEmirate: emirate, plateCategory: 'rental', registrationNumber: '', registrationExpiry: '',
  insuranceCompany: '', insurancePolicy: '', insuranceExpiry: '', ownership: 'owned', ownerName: '', investorSharePct: '', monthlyCost: '', purchaseCost: '', purchasedOn: '',
  homeLocationId, odometerKm: '', salikTag: '', gpsDeviceId: '', notes: '',
});

const BODY_TYPES: [string, string][] = [
  ['sedan', 'Sedan'], ['hatchback', 'Hatchback'], ['suv', 'SUV'], ['crossover', 'Crossover'], ['coupe', 'Coupe'], ['convertible', 'Convertible'],
  ['pickup', 'Pickup'], ['van', 'Van'], ['minivan', 'Minivan'], ['wagon', 'Estate / wagon'], ['bus', 'Bus'], ['truck', 'Truck'], ['other', 'Other'],
];
const EMIRATES = ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3 border-t border-subtle pt-4 first:border-0 first:pt-0">
      <legend className="pb-1 text-[13px] font-semibold uppercase tracking-wide text-fg-2">{title}</legend>
      {children}
    </fieldset>
  );
}

export function VehicleFields({
  v, set, classes, locations, currency, idPrefix = 'v',
}: {
  v: VehicleFormValues;
  set: (patch: Partial<VehicleFormValues>) => void;
  classes: { id: string; label: string; code?: string }[];
  locations: { id: string; label: string }[];
  currency: string;
  idPrefix?: string;
}) {
  const id = (k: string) => `${idPrefix}-${k}`;
  const text = (k: keyof VehicleFormValues, label: string, opts: { optional?: boolean; hint?: string; mono?: boolean; inputMode?: 'numeric' | 'decimal'; list?: string; maxLength?: number; type?: string } = {}) => (
    <Field label={label} htmlFor={id(k)} optional={opts.optional} hint={opts.hint}>
      <Input id={id(k)} type={opts.type} value={v[k]} mono={opts.mono} inputMode={opts.inputMode} list={opts.list} maxLength={opts.maxLength} onChange={(e) => set({ [k]: e.target.value } as Partial<VehicleFormValues>)} />
    </Field>
  );
  const select = (k: keyof VehicleFormValues, label: string, options: [string, string][], opts: { optional?: boolean } = {}) => (
    <Field label={label} htmlFor={id(k)} optional={opts.optional}>
      <Select id={id(k)} value={v[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<VehicleFormValues>)}>
        {opts.optional && <option value="">—</option>}
        {options.map(([value, l]) => <option key={value} value={value}>{l}</option>)}
      </Select>
    </Field>
  );
  return (
    <div className="flex flex-col gap-4">
      {/* The essentials first (DR-30): enough to rent the car out. Everything else is under "More details". */}
      <Section title="The car">
        <datalist id={id('makes')}>{CATALOG_MAKES.map((m) => <option key={m} value={m} />)}</datalist>
        <datalist id={id('models')}>{modelsOf(v.make).map((m) => <option key={m.model} value={m.model}>{catalogClass(m.classCode)?.name}</option>)}</datalist>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {text('make', 'Make (company)', { list: id('makes'), hint: 'Pick from the list or type any make' })}
          <Field label="Model" htmlFor={id('model')} hint={v.make && modelsOf(v.make).length ? `${modelsOf(v.make).length} ${v.make} models listed` : undefined}>
            <Input id={id('model')} value={v.model} list={id('models')} onChange={(e) => {
              const model = e.target.value;
              // A catalog model fills its class, body, seats and fuel (still editable).
              const hit = findCatalogModel(v.make, model);
              const cls = hit ? classes.find((c) => c.code === hit.classCode) : undefined;
              set({ model, ...(hit ? { bodyType: hit.body, seats: String(hit.seats), fuel: hit.fuel, ...(cls ? { classId: cls.id } : {}) } : {}) });
            }} />
          </Field>
          {select('classId', 'Rental class', classes.map((c) => [c.id, c.label]))}
          {select('homeLocationId', 'Home branch', locations.map((l) => [l.id, l.label]))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {text('plateCode', 'Plate code', { optional: true, maxLength: 6, hint: 'e.g. A, AA, 17' })}
          {text('plate', 'Plate number', { mono: true })}
        </div>
      </Section>
      <details className="group rounded-[var(--radius-control)] border border-subtle px-4 py-1" open={!!(v.vin || v.year || v.insuranceCompany || v.registrationNumber)}>
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-accent-text">More details: year, VIN, registration, insurance, owner and cost</summary>
        <div className="flex flex-col gap-4 pb-4">
      <Section title="Specification">
        <div className="grid grid-cols-2 gap-3">
          {text('year', 'Year', { inputMode: 'numeric', maxLength: 4, hint: 'From 1990' })}
          {select('bodyType', 'Body type', BODY_TYPES, { optional: true })}
          {text('colour', 'Colour', { optional: true })}
          {text('seats', 'Seats', { inputMode: 'numeric', maxLength: 2 })}
          {text('doors', 'Doors', { inputMode: 'numeric', maxLength: 1 })}
          {select('transmission', 'Gearbox', [['automatic', 'Automatic'], ['manual', 'Manual']])}
          {select('fuel', 'Fuel', [['petrol', 'Petrol'], ['diesel', 'Diesel'], ['hybrid', 'Hybrid'], ['electric', 'Electric']])}
        </div>
      </Section>
      <Section title="Identity">
        <div className="grid grid-cols-2 gap-3">
          {text('vin', 'Chassis number (VIN)', { optional: true, mono: true, maxLength: 17, hint: '17 characters' })}
          {text('engineNumber', 'Engine number', { optional: true, mono: true })}
        </div>
      </Section>
      <Section title="Registration">
        <datalist id={id('emirates')}>{EMIRATES.map((m) => <option key={m} value={m} />)}</datalist>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {text('plateEmirate', 'Emirate / state', { optional: true, list: id('emirates') })}
          {select('plateCategory', 'Plate type', [['rental', 'Rental'], ['private', 'Private'], ['commercial', 'Commercial'], ['other', 'Other']])}
          {text('registrationNumber', 'Registration (Mulkiya) no.', { optional: true, mono: true })}
          {text('registrationExpiry', 'Registration expires', { optional: true, type: 'date' })}
        </div>
      </Section>
      <Section title="Insurance">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {text('insuranceCompany', 'Insurer', { optional: true })}
          {text('insurancePolicy', 'Policy number', { optional: true, mono: true })}
          {text('insuranceExpiry', 'Insurance expires', { optional: true, type: 'date' })}
        </div>
      </Section>
      <Section title="Owner and cost">
        <div className="grid grid-cols-2 gap-3">
          {select('ownership', 'Ownership', [['owned', 'Owned by the business'], ['leased', 'Leased'], ['investor', 'Investor-owned'], ['hired_in', 'Hired in from another company']])}
          {v.ownership !== 'owned' ? text('ownerName', v.ownership === 'leased' ? 'Lessor' : v.ownership === 'hired_in' ? 'Supplier' : 'Owner', { optional: v.ownership !== 'investor' }) : <span />}
          {v.ownership === 'investor' && text('investorSharePct', 'Owner’s revenue share %', { inputMode: 'decimal' })}
          {text('monthlyCost', `Monthly cost (${currency})`, { optional: true, inputMode: 'decimal', hint: 'Lease, finance or hire-in' })}
          {text('purchaseCost', `Purchase price (${currency})`, { optional: true, inputMode: 'decimal' })}
          {text('purchasedOn', 'Bought on', { optional: true, type: 'date' })}
        </div>
      </Section>
      <Section title="Where and tracking">
        <div className="grid grid-cols-2 gap-3">
          {text('odometerKm', 'Odometer (km)', { optional: true, inputMode: 'numeric' })}
          {text('salikTag', 'Salik / Darb tag', { optional: true, mono: true })}
          {text('gpsDeviceId', 'GPS tracker ID', { optional: true, mono: true })}
        </div>
        <Field label="Notes" htmlFor={id('notes')} optional>
          <Textarea id={id('notes')} rows={2} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
      </Section>
        </div>
      </details>
    </div>
  );
}
