'use client';

import { CATALOG_MAKES, findCatalogModel, modelsOf } from '@rental/cars';
import { useRouter } from 'next/navigation';
import { ArrowRight, Car, CreditCard, Store } from 'lucide-react';
import { useState, useTransition, type FormEvent } from 'react';
import { BrandMark, Button, cx, Field, Input, Notice, PRODUCT_NAME, Select } from '@/components/kit';
import { carQuickStartAction } from '@/server/actions/onboarding';

type ClassOption = { id: string; name: string; example: string | null; code?: string };

/**
 * Car Quick start: replaces the event-era wizard for a car business (DR-17 to DR-26). Everything is
 * optional; Home then shows the "Get ready" checklist with the rest (prices, logo, staff, payments, 2FA).
 */
export function CarQuickStart({ slug, business, branch, classes }: { slug: string; business: string; branch: string | null; classes: ClassOption[] }) {
  const router = useRouter();
  const [addCar, setAddCar] = useState(true);
  const [car, setCar] = useState({ classId: classes[0]?.id ?? '', make: '', model: '', plate: '' });
  const [pay, setPay] = useState<'counter' | 'card'>('counter');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await carQuickStartAction(slug, { car: addCar ? car : null, pay });
      if (!r.ok) {
        setErrors(Object.fromEntries(Object.entries(r.fieldErrors ?? {}).map(([k, v]) => [k.replace(/^car\./, ''), v])));
        setError(r.error);
        return;
      }
      router.push(r.data!.href);
      router.refresh();
    });
  };

  return (
    <main id="main" className="min-h-dvh bg-canvas px-[var(--gutter)] py-10">
      <div className="mx-auto w-full max-w-[560px]">
        <div className="mb-8 inline-flex items-center gap-2.5">
          <BrandMark size={34} dark />
          <span className="font-display text-xl font-bold text-fg">{PRODUCT_NAME}</span>
        </div>
        <h1 className="font-display text-[32px] font-extrabold leading-tight tracking-[-0.02em] text-fg">Quick start</h1>
        <p className="mt-2 text-base text-fg-2">
          {business} is ready with car classes, prices and rental rules for your country. Two quick questions, both optional.
        </p>
        {error && <Notice kind="danger" className="mt-5">{error}</Notice>}

        <form onSubmit={submit} noValidate className="mt-8 flex flex-col gap-6">
          <section className="rounded-2xl border border-line bg-surface p-5">
            <div className="flex items-start justify-between gap-3">
              <h2 className="flex items-center gap-2 text-lg font-bold text-fg"><Car className="size-5" aria-hidden="true" /> Add your first car</h2>
              <button type="button" onClick={() => setAddCar((a) => !a)} className="min-h-11 px-2 text-sm font-semibold text-accent-text hover:underline">{addCar ? 'Skip' : 'Add a car'}</button>
            </div>
            {addCar ? (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field label="Class" htmlFor="qs-class" error={errors.classId} className="sm:col-span-2">
                  <Select id="qs-class" value={car.classId} onChange={(e) => setCar({ ...car, classId: e.target.value })} className="h-12">
                    {classes.map((c) => <option key={c.id} value={c.id}>{c.name}{c.example ? ` · e.g. ${c.example}` : ''}</option>)}
                  </Select>
                </Field>
                <datalist id="qs-makes">{CATALOG_MAKES.map((m) => <option key={m} value={m} />)}</datalist>
                <datalist id="qs-models">{modelsOf(car.make).map((m) => <option key={m.model} value={m.model} />)}</datalist>
                <Field label="Make" htmlFor="qs-make" error={errors.make}>
                  <Input id="qs-make" list="qs-makes" placeholder="Toyota" value={car.make} onChange={(e) => setCar({ ...car, make: e.target.value })} invalid={!!errors.make} className="h-12" />
                </Field>
                <Field label="Model" htmlFor="qs-model" error={errors.model}>
                  <Input id="qs-model" list="qs-models" placeholder="Corolla" value={car.model} invalid={!!errors.model} className="h-12" onChange={(e) => {
                    // A catalog model picks its usual class (still editable above).
                    const hit = findCatalogModel(car.make, e.target.value);
                    const cls = hit ? classes.find((c) => c.code === hit.classCode) : undefined;
                    setCar({ ...car, model: e.target.value, ...(cls ? { classId: cls.id } : {}) });
                  }} />
                </Field>
                <Field label="Plate number" htmlFor="qs-plate" error={errors.plate} className="sm:col-span-2">
                  <Input id="qs-plate" dir="ltr" placeholder="D 48213" value={car.plate} onChange={(e) => setCar({ ...car, plate: e.target.value.toUpperCase() })} invalid={!!errors.plate} className="h-12" />
                </Field>
                <p className="text-sm text-fg-2 sm:col-span-2">
                  {branch ? <>It starts at <strong className="text-fg">{branch}</strong>. </> : null}Add VIN, insurance and the rest later from Fleet.
                </p>
              </div>
            ) : (
              <p className="mt-2 text-sm text-fg-2">You can add cars any time from Fleet.</p>
            )}
          </section>

          <fieldset className="rounded-2xl border border-line bg-surface p-5">
            <legend className="sr-only">How will customers pay?</legend>
            <p className="text-lg font-bold text-fg" aria-hidden="true">How will customers pay?</p>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {([['counter', Store, 'At the counter', 'Cash or card machine. Nothing to set up.'], ['card', CreditCard, 'Online card', 'Connect a card gateway later from the checklist.']] as const).map(([id, Icon, label, sub]) => (
                <label key={id} className={cx('flex min-h-11 cursor-pointer flex-col gap-1 rounded-xl border-[1.5px] px-4 py-3 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent', pay === id ? 'border-fg bg-surface-2' : 'border-line')}>
                  <input type="radio" name="pay" value={id} checked={pay === id} onChange={() => setPay(id)} className="sr-only" />
                  <span className="flex items-center gap-2 font-semibold text-fg"><Icon className="size-4" aria-hidden="true" /> {label}</span>
                  <span className="text-sm text-fg-2">{sub}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <Button type="submit" size="lg" className="w-full" pending={pending} data-testid="quick-start-go">
            Go to my dashboard <ArrowRight className="size-4 rtl:rotate-180" />
          </Button>
          <p className="text-center text-sm text-fg-2">Free for 30 days. No card needed.</p>
        </form>
      </div>
    </main>
  );
}
