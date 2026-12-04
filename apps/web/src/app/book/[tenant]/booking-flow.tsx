'use client';

import { ArrowLeft, ArrowRight, CalendarDays, Check, MapPin } from 'lucide-react';
import { useMemo, useState, useTransition, type FormEvent } from 'react';
import { wallTimeToUtc } from '@rental/core';
import { format, money } from '@rental/kernel';
import { CarPicture } from '@/components/car-art';
import { Button, Checkbox, cx, Field, Input, Notice, Select } from '@/components/kit';
import { onlineBookAction, onlineSearchAction } from '@/server/actions/online-booking';

type Branch = { id: string; name: string; city: string | null; mode: 'request' | 'instant'; leadHours: number; timezone: string };
type Catalog = {
  branches: Branch[]; currency: string; country: string | null;
  classes: { id: string; code: string; name: string; example: string | null; bookedAs: string }[];
  extras: { code: string; label: string; price: number; per: string }[];
  protection: { code: string; label: string; perDay: number }[];
};
type Offer = { classId: string; code: string; name: string; example: string | null; bookedAs: string; free: number; total: number; perDay: number; days: number; deposit: number; currency: string; taxInclusive: boolean; allowed: boolean; reason: string | null };
type Booked = { number: string; status: 'confirmed' | 'requested' | 'pending_approval'; link: string; total: number; deposit: number; currency: string };

const LICENCE_COUNTRIES: [string, string][] = [
  ['AE', 'United Arab Emirates'], ['SA', 'Saudi Arabia'], ['QA', 'Qatar'], ['OM', 'Oman'], ['KW', 'Kuwait'], ['BH', 'Bahrain'], ['US', 'United States'], ['CA', 'Canada'],
  ['GB', 'United Kingdom'], ['IE', 'Ireland'], ['DE', 'Germany'], ['FR', 'France'], ['IT', 'Italy'], ['ES', 'Spain'], ['NL', 'Netherlands'], ['CH', 'Switzerland'], ['SE', 'Sweden'],
  ['RU', 'Russia'], ['IN', 'India'], ['PK', 'Pakistan'], ['PH', 'Philippines'], ['CN', 'China'], ['JP', 'Japan'], ['KR', 'South Korea'], ['AU', 'Australia'], ['NZ', 'New Zealand'],
  ['EG', 'Egypt'], ['JO', 'Jordan'], ['LB', 'Lebanon'], ['ZA', 'South Africa'], ['NG', 'Nigeria'], ['BR', 'Brazil'], ['MX', 'Mexico'], ['TR', 'Turkey'],
];
const plusDays = (n: number) => { const d = new Date(Date.now() + n * 86_400_000); return d.toISOString().slice(0, 10); };

/** Book a car in four short steps: when and where, the car, extras, the driver. */
export function BookingFlow({ slug, tenantId, business, catalog }: {
  slug: string; tenantId: string; business: { name: string; phone: string | null; logo: string | null; country: string | null; locale: string }; catalog: Catalog;
}) {
  const [step, setStep] = useState<'search' | 'choose' | 'extras' | 'driver' | 'done'>('search');
  const [q, setQ] = useState({ locationId: catalog.branches[0]!.id, pickupDate: plusDays(1), pickupTime: '10:00', returnDate: plusDays(4), returnTime: '10:00', age: '30', resident: true, licenceCountry: business.country ?? 'US' });
  const [offers, setOffers] = useState<Offer[]>([]);
  const [classId, setClassId] = useState<string | null>(null);
  const [chosenExtras, setChosenExtras] = useState<Record<string, number>>({});
  const [protection, setProtection] = useState<string>('');
  const [who, setWho] = useState({ firstName: '', lastName: '', email: '', phone: '', flightNumber: '', acceptTerms: false, website: '' });
  const [booked, setBooked] = useState<Booked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const branch = catalog.branches.find((b) => b.id === q.locationId)!;
  const fm = (n: number, cur = catalog.currency) => format(money(n, cur), business.locale);
  const payload = (over: Partial<{ extras: Record<string, number>; protection: string }> = {}) => ({
    locationId: q.locationId,
    pickupAt: wallTimeToUtc(q.pickupDate, q.pickupTime, branch.timezone).toISOString(),
    returnAt: wallTimeToUtc(q.returnDate, q.returnTime, branch.timezone).toISOString(),
    driver: { age: Number(q.age), resident: q.resident, licenceCountry: q.licenceCountry },
    extras: Object.entries(over.extras ?? chosenExtras).filter(([, n]) => n > 0).map(([code, quantity]) => ({ code, quantity })),
    protection: (over.protection ?? protection) || null,
  });
  const offer = useMemo(() => offers.find((o) => o.classId === classId) ?? null, [offers, classId]);

  const runSearch = (next: 'choose' | 'stay', over?: Partial<{ extras: Record<string, number>; protection: string }>) =>
    start(async () => {
      setError(null);
      if (!/^\d{1,3}$/.test(q.age) || Number(q.age) < 16) { setError('Enter the driver’s age (16 or more).'); return; }
      const r = await onlineSearchAction(slug, payload(over));
      if (!r.ok) { setError(r.error); return; }
      setOffers(r.data ?? []);
      if (next === 'choose') setStep('choose');
    });

  const book = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await onlineBookAction(slug, { ...payload(), classId, ...who });
      if (!r.ok) { setError(r.error); return; }
      setBooked(r.data!);
      setStep('done');
    });
  };

  const steps = ['When & where', 'Car', 'Extras', 'Driver'] as const;
  const at = { search: 0, choose: 1, extras: 2, driver: 3, done: 4 }[step];

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="border-b border-subtle bg-surface">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-[var(--gutter)] py-4">
          {business.logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={business.logo} alt="" className="h-10 w-auto max-w-[140px] object-contain" />
          ) : (
            <span className="grid size-10 place-items-center rounded-xl bg-accent font-bold text-on-accent">{business.name.slice(0, 2).toUpperCase()}</span>
          )}
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-bold text-fg">{business.name}</p>
            <p className="text-[13px] text-fg-2">Book a car online{business.phone ? ` · ${business.phone}` : ''}</p>
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-5xl px-[var(--gutter)] py-6">
        {step !== 'done' && (
          <ol className="mb-6 grid grid-cols-4 gap-2 text-[13px]" aria-label="Steps">
            {steps.map((s, i) => (
              <li key={s} className={cx('flex items-center gap-2 rounded-full px-3 py-2 font-semibold', i === at ? 'bg-accent text-on-accent' : i < at ? 'bg-success-bg text-success' : 'bg-surface-2 text-fg-2')} aria-current={i === at ? 'step' : undefined}>
                {i < at ? <Check className="size-4" aria-hidden="true" /> : <span aria-hidden="true">{i + 1}</span>}
                <span className="truncate">{s}</span>
              </li>
            ))}
          </ol>
        )}
        {error && <Notice kind="danger" className="mb-5">{error}</Notice>}

        {step === 'search' && (
          <form onSubmit={(e) => { e.preventDefault(); runSearch('choose'); }} className="grid gap-5 rounded-[var(--radius-card)] border border-subtle bg-surface p-5 sm:p-6" data-testid="book-search">
            <h1 className="font-display text-2xl font-extrabold text-fg">Find a car</h1>
            <Field label="Pick-up branch" htmlFor="bk-branch">
              <Select id="bk-branch" value={q.locationId} onChange={(e) => setQ({ ...q, locationId: e.target.value })} className="h-12">
                {catalog.branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.city && !b.name.includes(b.city) ? `, ${b.city}` : ''}</option>)}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <fieldset className="grid grid-cols-[1fr_auto] gap-2">
                <legend className="mb-1.5 text-sm font-semibold text-fg">Pick-up</legend>
                <Input type="date" aria-label="Pick-up date" min={plusDays(0)} value={q.pickupDate} onChange={(e) => setQ({ ...q, pickupDate: e.target.value })} className="h-12" />
                <Input type="time" aria-label="Pick-up time" value={q.pickupTime} onChange={(e) => setQ({ ...q, pickupTime: e.target.value })} className="h-12 w-32" />
              </fieldset>
              <fieldset className="grid grid-cols-[1fr_auto] gap-2">
                <legend className="mb-1.5 text-sm font-semibold text-fg">Return</legend>
                <Input type="date" aria-label="Return date" min={q.pickupDate} value={q.returnDate} onChange={(e) => setQ({ ...q, returnDate: e.target.value })} className="h-12" />
                <Input type="time" aria-label="Return time" value={q.returnTime} onChange={(e) => setQ({ ...q, returnTime: e.target.value })} className="h-12 w-32" />
              </fieldset>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Driver's age" htmlFor="bk-age">
                <Input id="bk-age" inputMode="numeric" maxLength={3} value={q.age} onChange={(e) => setQ({ ...q, age: e.target.value.replace(/\D/g, '') })} className="h-12" />
              </Field>
              <Field label="Driving licence from" htmlFor="bk-lic">
                <Select id="bk-lic" value={q.licenceCountry} onChange={(e) => setQ({ ...q, licenceCountry: e.target.value })} className="h-12">
                  {LICENCE_COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                </Select>
              </Field>
              <Field label="You live here" htmlFor="bk-res">
                <Select id="bk-res" value={q.resident ? 'yes' : 'no'} onChange={(e) => setQ({ ...q, resident: e.target.value === 'yes' })} className="h-12">
                  <option value="yes">Yes, resident</option>
                  <option value="no">No, visiting</option>
                </Select>
              </Field>
            </div>
            <p className="flex items-center gap-2 text-[13px] text-fg-2"><CalendarDays className="size-4" aria-hidden="true" /> Book at least {branch.leadHours} hour{branch.leadHours === 1 ? '' : 's'} ahead. Times are local to the branch.</p>
            <Button type="submit" size="lg" pending={pending} data-testid="book-find">Show available cars <ArrowRight className="size-4 rtl:rotate-180" /></Button>
          </form>
        )}

        {step === 'choose' && (
          <section aria-labelledby="choose-h">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h1 id="choose-h" className="font-display text-2xl font-extrabold text-fg">Choose your car</h1>
                <p className="flex items-center gap-1.5 text-sm text-fg-2"><MapPin className="size-4" aria-hidden="true" /> {branch.name} · {q.pickupDate} {q.pickupTime} to {q.returnDate} {q.returnTime}</p>
              </div>
              <Button variant="secondary" icon={<ArrowLeft className="size-4 rtl:rotate-180" />} onClick={() => setStep('search')}>Change search</Button>
            </div>
            {offers.length === 0 ? (
              <Notice kind="info">No cars for these dates. Try other dates{business.phone ? ` or call ${business.phone}` : ''}.</Notice>
            ) : (
              <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="book-offers">
                {offers.map((o) => (
                  <li key={o.classId} className={cx('flex flex-col overflow-hidden rounded-[var(--radius-card)] border bg-surface', o.allowed ? 'border-subtle' : 'border-subtle opacity-60')}>
                    <CarPicture tenantId={tenantId} classCode={o.code} example={o.example} alt={o.name} className="h-36 w-full rounded-none" />
                    <div className="flex flex-1 flex-col gap-1 p-4">
                      <p className="font-semibold text-fg">{o.name}</p>
                      <p className="text-sm text-fg-2">{o.example ?? ''}</p>
                      <p className="mt-2 text-2xl font-bold text-fg">{fm(o.total, o.currency)}</p>
                      <p className="text-[13px] text-fg-2">{o.days} day{o.days === 1 ? '' : 's'} · about {fm(o.perDay, o.currency)} a day · {o.taxInclusive ? 'tax included' : 'plus tax'}</p>
                      {o.deposit > 0 && <p className="text-[13px] text-fg-2">Deposit at pick-up: {fm(o.deposit, o.currency)}</p>}
                      {o.allowed && o.free <= 2 && <p className="text-[13px] font-semibold text-warning-fg">Only {o.free} left</p>}
                      {!o.allowed && <p className="text-[13px] font-semibold text-danger-fg">{o.reason}</p>}
                      <Button className="mt-auto" disabled={!o.allowed} onClick={() => { setClassId(o.classId); setStep(catalog.extras.length || catalog.protection.length ? 'extras' : 'driver'); }} data-testid={`book-pick-${o.code}`}>
                        {o.allowed ? 'Choose' : 'Not available'}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {step === 'extras' && offer && (
          <section className="grid gap-5 lg:grid-cols-[1fr_320px]">
            <div className="flex flex-col gap-5 rounded-[var(--radius-card)] border border-subtle bg-surface p-5">
              <h1 className="font-display text-2xl font-extrabold text-fg">Extras and protection</h1>
              {catalog.extras.length > 0 && (
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 font-semibold text-fg">Extras</legend>
                  {catalog.extras.map((x) => (
                    <Checkbox key={x.code} checked={(chosenExtras[x.code] ?? 0) > 0} onChange={(c) => { const next = { ...chosenExtras, [x.code]: c ? 1 : 0 }; setChosenExtras(next); runSearch('stay', { extras: next }); }}>
                      <span className="text-fg">{x.label}</span> <span className="text-fg-2">· {fm(x.price)} {x.per === 'day' ? 'a day' : 'per rental'}</span>
                    </Checkbox>
                  ))}
                </fieldset>
              )}
              {catalog.protection.length > 0 && (
                <Field label="Protection" htmlFor="bk-prot" hint="Lowers what you pay if the car is damaged.">
                  <Select id="bk-prot" value={protection} onChange={(e) => { setProtection(e.target.value); runSearch('stay', { protection: e.target.value }); }} className="h-12">
                    <option value="">Basic (included)</option>
                    {catalog.protection.map((p) => <option key={p.code} value={p.code}>{p.label} · {fm(p.perDay)} a day</option>)}
                  </Select>
                </Field>
              )}
              <div className="flex justify-between gap-2">
                <Button variant="secondary" icon={<ArrowLeft className="size-4 rtl:rotate-180" />} onClick={() => setStep('choose')}>Back</Button>
                <Button pending={pending} onClick={() => setStep('driver')}>Continue <ArrowRight className="size-4 rtl:rotate-180" /></Button>
              </div>
            </div>
            <Summary offer={offer} branch={branch} q={q} fm={fm} />
          </section>
        )}

        {step === 'driver' && offer && (
          <section className="grid gap-5 lg:grid-cols-[1fr_320px]">
            <form onSubmit={book} noValidate className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-subtle bg-surface p-5">
              <h1 className="font-display text-2xl font-extrabold text-fg">Driver details</h1>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First name" htmlFor="bk-first"><Input id="bk-first" autoComplete="given-name" value={who.firstName} onChange={(e) => setWho({ ...who, firstName: e.target.value })} className="h-12" /></Field>
                <Field label="Last name" htmlFor="bk-last"><Input id="bk-last" autoComplete="family-name" value={who.lastName} onChange={(e) => setWho({ ...who, lastName: e.target.value })} className="h-12" /></Field>
                <Field label="Email" htmlFor="bk-email"><Input id="bk-email" type="email" inputMode="email" autoComplete="email" dir="ltr" value={who.email} onChange={(e) => setWho({ ...who, email: e.target.value })} className="h-12" /></Field>
                <Field label="Mobile" htmlFor="bk-phone"><Input id="bk-phone" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" placeholder="+" value={who.phone} onChange={(e) => setWho({ ...who, phone: e.target.value })} className="h-12" /></Field>
                <Field label="Flight number (optional)" htmlFor="bk-flight"><Input id="bk-flight" value={who.flightNumber} onChange={(e) => setWho({ ...who, flightNumber: e.target.value.toUpperCase() })} className="h-12" /></Field>
              </div>
              <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                <label htmlFor="bk-website">Website</label>
                <input id="bk-website" tabIndex={-1} autoComplete="off" value={who.website} onChange={(e) => setWho({ ...who, website: e.target.value })} />
              </div>
              <Checkbox checked={who.acceptTerms} onChange={(c) => setWho({ ...who, acceptTerms: c })}>
                I agree to the rental terms. The driver brings their licence and ID to pick-up, or uploads them from the link we send.
              </Checkbox>
              <p className="text-[13px] text-fg-2">You pay at pick-up. No card is needed now.</p>
              <div className="flex justify-between gap-2">
                <Button type="button" variant="secondary" icon={<ArrowLeft className="size-4 rtl:rotate-180" />} onClick={() => setStep(catalog.extras.length || catalog.protection.length ? 'extras' : 'choose')}>Back</Button>
                <Button type="submit" size="lg" pending={pending} data-testid="book-submit">{branch.mode === 'instant' ? 'Book now' : 'Send booking request'}</Button>
              </div>
            </form>
            <Summary offer={offer} branch={branch} q={q} fm={fm} />
          </section>
        )}

        {step === 'done' && booked && (
          <section className="mx-auto max-w-xl rounded-[var(--radius-card)] border border-subtle bg-surface p-6 text-center" data-testid="book-done">
            <div className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-success-bg text-success"><Check className="size-7" /></div>
            <h1 className="font-display text-2xl font-extrabold text-fg">
              {booked.status === 'confirmed' ? 'Your car is booked' : booked.status === 'pending_approval' ? 'Booking received' : 'Request sent'}
            </h1>
            <p className="mt-2 text-fg-2">
              Booking <strong className="mono text-fg">{booked.number}</strong>.{' '}
              {booked.status === 'confirmed' ? 'We emailed you the details.' : 'We will confirm by email shortly.'}
            </p>
            <p className="mt-3 text-sm text-fg-2">Total {fm(booked.total, booked.currency)}{booked.deposit > 0 ? ` · deposit at pick-up ${fm(booked.deposit, booked.currency)}` : ''} · you pay at pick-up.</p>
            <a href={booked.link} className="mt-6 inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-accent px-6 font-semibold text-on-accent hover:brightness-95" data-testid="book-link">
              Upload documents and sign now <ArrowRight className="size-4 rtl:rotate-180" />
            </a>
            <p className="mt-3 text-[13px] text-fg-2">Doing it now makes pick-up quicker. You can also do it later from the link in your email.</p>
          </section>
        )}
      </main>
    </div>
  );
}

function Summary({ offer, branch, q, fm }: { offer: Offer; branch: Branch; q: { pickupDate: string; pickupTime: string; returnDate: string; returnTime: string }; fm: (n: number, c?: string) => string }) {
  return (
    <aside className="h-fit rounded-[var(--radius-card)] border border-subtle bg-surface p-5 lg:sticky lg:top-6" aria-label="Your booking">
      <p className="font-semibold text-fg">{offer.name}</p>
      <p className="text-sm text-fg-2">{offer.example}</p>
      <dl className="mt-3 grid gap-1 text-sm">
        <div className="flex justify-between gap-2"><dt className="text-fg-2">Branch</dt><dd className="text-end text-fg">{branch.name}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-fg-2">Pick-up</dt><dd className="text-end text-fg">{q.pickupDate} {q.pickupTime}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-fg-2">Return</dt><dd className="text-end text-fg">{q.returnDate} {q.returnTime}</dd></div>
        <div className="mt-2 flex justify-between gap-2 border-t border-subtle pt-2"><dt className="font-semibold text-fg">Total</dt><dd className="mono font-semibold text-fg">{fm(offer.total, offer.currency)}</dd></div>
        {offer.deposit > 0 && <div className="flex justify-between gap-2"><dt className="text-fg-2">Deposit at pick-up</dt><dd className="mono text-fg">{fm(offer.deposit, offer.currency)}</dd></div>}
      </dl>
    </aside>
  );
}
