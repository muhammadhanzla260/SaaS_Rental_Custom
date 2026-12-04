'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, useTransition } from 'react';
import { wallTimeToUtc } from '@rental/core';
import { Button, Card, CardHeader, Field, Input, Notice, PageTitle, Pill, Select, useToast } from '@/components/kit';
import { cancelReservationAction, confirmReservationAction, holdReservationAction, testBenchAction, type BenchResult } from '@/server/actions/cars';
import { quickCustomerAction, searchCustomersAction, type CustomerHit } from '@/server/actions/commerce';

type Opt = { id: string; label: string };
type Driver = { name: string; age: string; resident: boolean; licenceCountry: string };

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

export function CounterBooking({ slug, timezone, country, classes, locations, extras, protection, initialCustomer = null }: { slug: string; timezone: string; country: string; initialCustomer?: CustomerHit | null; classes: (Opt & { available: number })[]; locations: Opt[]; extras: { code: string; label: string }[]; protection: { code: string; label: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const [customer, setCustomer] = useState<CustomerHit | null>(initialCustomer);
  const [newCust, setNewCust] = useState<{ firstName: string; lastName: string; phone: string; email: string } | null>(null);
  const [custErrors, setCustErrors] = useState<Record<string, string>>({});
  const [classId, setClassId] = useState(classes[0]?.id ?? '');
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [pickupDate, setPickupDate] = useState(plusDays(today(), 1));
  const [pickupTime, setPickupTime] = useState('10:00');
  const [returnDate, setReturnDate] = useState(plusDays(today(), 4));
  const [returnTime, setReturnTime] = useState('10:00');
  const [drivers, setDrivers] = useState<Driver[]>([{ name: initialCustomer?.name ?? '', age: '30', resident: true, licenceCountry: country }]);
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [prot, setProt] = useState('');
  const [quote, setQuote] = useState<BenchResult | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [held, setHeld] = useState<{ id: string; number: string } | null>(null);
  const [outcome, setOutcome] = useState<{ status: string; reasons?: string[] } | null>(null);
  const startedAt = useRef(Date.now());

  // Customer search, as you type.
  useEffect(() => {
    if (customer || q.trim().length < 2) {
      setHits([]);
      return;
    }
    const t = setTimeout(async () => {
      const r = await searchCustomersAction(slug, q);
      if (r.ok) setHits(r.data ?? []);
    }, 200);
    return () => clearTimeout(t);
  }, [q, customer, slug]);

  const payload = () => ({
    classId,
    locationId,
    pickupAt: wallTimeToUtc(pickupDate, pickupTime, timezone).toISOString(),
    returnAt: wallTimeToUtc(returnDate, returnTime, timezone).toISOString(),
    drivers: drivers.map((d, i) => ({ age: Number(d.age) || 0, primary: i === 0, resident: d.resident, licenceCountry: d.licenceCountry })),
    extras: Object.entries(chosen).filter(([, n]) => n > 0).map(([code, quantity]) => ({ code, quantity })),
    protection: prot || null,
    stage: 'confirm' as const,
  });

  // Live quote whenever the booking changes (the server re-prices at every gate).
  useEffect(() => {
    if (!classId || !locationId) return;
    // A quote that no longer matches the form is never shown (AM-02, AM-04): clear it and say why.
    const badAge = drivers.findIndex((d) => !/^\d{1,3}$/.test(d.age.trim()) || Number(d.age) < 16 || Number(d.age) > 110);
    if (badAge >= 0) {
      setQuote(null);
      setQuoteError(`Enter driver ${badAge + 1}'s age: a whole number, 16 or more.`);
      return;
    }
    if (drivers.some((d) => d.licenceCountry.length !== 2)) {
      setQuote(null);
      setQuoteError('Pick the licence country for each driver.');
      return;
    }
    const t = setTimeout(async () => {
      const r = await testBenchAction(slug, { ...payload(), mode: 'booking' });
      if (r.ok) {
        setQuote(r.data!);
        setQuoteError(null);
      } else {
        setQuote(null);
        setQuoteError(r.error);
      }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classId, locationId, pickupDate, pickupTime, returnDate, returnTime, JSON.stringify(drivers), JSON.stringify(chosen), prot]);

  const pick = (c: CustomerHit) => {
    setCustomer(c);
    setHits([]);
    setDrivers((ds) => ds.map((d, i) => (i === 0 && !d.name ? { ...d, name: c.name } : d)));
  };

  const addCustomer = () =>
    start(async () => {
      if (!newCust) return;
      const r = await quickCustomerAction(slug, { firstName: newCust.firstName, lastName: newCust.lastName, phone: newCust.phone || undefined, email: newCust.email || undefined, address: { country } });
      if (!r.ok) {
        // Say exactly which field is wrong, under the field (the toast alone says nothing useful).
        const fe = { ...(r.fieldErrors ?? {}) };
        if (fe.phone) fe.phone = `Not a valid ${country === 'AE' ? 'UAE' : 'local'} number. For a number from another country, start with + and the country code (e.g. +92 309 1711019).`;
        setCustErrors(fe);
        const first = Object.values(fe)[0];
        return toast(first ? (fe.phone ? 'Check the mobile number' : first) : r.error, 'error');
      }
      setCustErrors({});
      setNewCust(null);
      pick(r.data!);
    });

  const hold = () =>
    start(async () => {
      if (!customer) return toast('Pick or add the customer first.', 'error');
      const r = await holdReservationAction(slug, { ...payload(), customerId: customer.id, driverNames: drivers.map((d) => d.name.trim() || customer.name) });
      if (!r.ok) return toast(r.error, 'error');
      setHeld({ id: r.data!.id, number: r.data!.number });
      toast(`${r.data!.number} held`);
    });

  const confirm = () =>
    start(async () => {
      if (!held) return;
      const r = await confirmReservationAction(slug, held.id);
      if (!r.ok) return toast(r.error, 'error');
      setOutcome(r.data!);
      const secs = Math.round((Date.now() - startedAt.current) / 1000);
      // The action revalidates the bookings pages on the server (no extra refresh to race a navigation).
      toast(r.data!.status === 'confirmed' ? `Confirmed in ${secs} s` : 'Sent for approval');
    });

  const release = () =>
    start(async () => {
      if (!held) return;
      const r = await cancelReservationAction(slug, held.id, 'Released at the counter');
      if (!r.ok) return toast(r.error, 'error');
      setHeld(null);
      setOutcome(null);
    });

  const locked = !!held;
  const setDriver = (i: number, patch: Partial<Driver>) => setDrivers((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const decisionTone = quote?.decision === 'deny' ? 'danger' : quote?.decision === 'approval' ? 'warning' : 'success';

  return (
    <main id="main" className="mx-auto flex w-full max-w-[1150px] flex-col gap-6 px-[var(--gutter)] py-6">
      <PageTitle eyebrow={<Link href={`/${slug}/reservations`} className="hover:underline">Bookings</Link>} title="New booking" sub="Customer, car and dates, then hold and confirm. Documents and signature can be finished later from a link." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3 p-5">
            <CardHeader title="1 · Customer" />
            {customer ? (
              <div className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] bg-sunken px-3 py-2">
                <span>
                  <span className="font-semibold text-fg">{customer.name}</span>
                  <span className="block text-[13px] text-fg-2">{[customer.phone, customer.email].filter(Boolean).join(' · ') || 'No contact yet'}{customer.tags.some((t) => t.toLowerCase() === 'blacklist') && ' · on the blacklist'}</span>
                </span>
                {!locked && <Button size="sm" variant="ghost" onClick={() => { setCustomer(null); setQ(''); }}>Change</Button>}
              </div>
            ) : newCust ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="First name" htmlFor="nc-first" error={custErrors.firstName}><Input id="nc-first" invalid={!!custErrors.firstName} value={newCust.firstName} onChange={(e) => setNewCust({ ...newCust, firstName: e.target.value })} /></Field>
                <Field label="Last name" htmlFor="nc-last" error={custErrors.lastName}><Input id="nc-last" invalid={!!custErrors.lastName} value={newCust.lastName} onChange={(e) => setNewCust({ ...newCust, lastName: e.target.value })} /></Field>
                <Field label="Mobile" htmlFor="nc-phone" error={custErrors.phone} hint={custErrors.phone ? undefined : 'Foreign number? Start with + and the country code.'}>
                  <Input id="nc-phone" inputMode="tel" autoComplete="tel" placeholder={country === 'AE' ? '+971 50 123 4567' : ''} invalid={!!custErrors.phone} value={newCust.phone} onChange={(e) => { setNewCust({ ...newCust, phone: e.target.value }); setCustErrors(({ phone: _p, ...rest }) => rest); }} />
                </Field>
                <Field label="Email" htmlFor="nc-email" optional error={custErrors.email}><Input id="nc-email" type="email" invalid={!!custErrors.email} value={newCust.email} onChange={(e) => { setNewCust({ ...newCust, email: e.target.value }); setCustErrors(({ email: _e, ...rest }) => rest); }} /></Field>
                <div className="flex gap-2 sm:col-span-2">
                  <Button size="sm" pending={pending} disabled={!newCust.firstName.trim()} onClick={addCustomer}>Add customer</Button>
                  <Button size="sm" variant="ghost" onClick={() => setNewCust(null)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="relative">
                <Field label="Find by name, mobile or email" htmlFor="cust-q">
                  <Input id="cust-q" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Start typing…" />
                </Field>
                {hits.length > 0 && (
                  <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-[var(--radius-control)] border border-subtle bg-surface shadow-[var(--shadow-float)]" role="listbox" aria-label="Customers">
                    {hits.map((h) => (
                      <li key={h.id}>
                        <button type="button" role="option" aria-selected="false" onClick={() => pick(h)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm hover:bg-sunken">
                          <span className="font-semibold text-fg">{h.name}</span>
                          <span className="text-[12px] text-fg-3">{h.phone ?? h.email ?? ''}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} className="mt-2" onClick={() => setNewCust({ firstName: q.split(' ')[0] ?? '', lastName: q.split(' ').slice(1).join(' '), phone: '', email: '' })}>
                  New customer
                </Button>
              </div>
            )}
          </Card>

          <Card className="flex flex-col gap-3 p-5">
            <CardHeader title="2 · Car and dates" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Class" htmlFor="cb-class" className="sm:col-span-2">
                <Select id="cb-class" value={classId} disabled={locked} onChange={(e) => setClassId(e.target.value)}>
                  {classes.map((c) => <option key={c.id} value={c.id}>{c.label} — {c.available} available now</option>)}
                </Select>
              </Field>
              <Field label="Branch" htmlFor="cb-branch" className="sm:col-span-2">
                <Select id="cb-branch" value={locationId} disabled={locked} onChange={(e) => setLocationId(e.target.value)}>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </Select>
              </Field>
              <Field label="Pickup" htmlFor="cb-pd" className="sm:col-span-2">
                <div className="flex gap-2">
                  <Input id="cb-pd" type="date" disabled={locked} value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
                  <Input aria-label="Pickup time" type="time" disabled={locked} value={pickupTime} onChange={(e) => setPickupTime(e.target.value)} className="w-36" />
                </div>
              </Field>
              <Field label="Return" htmlFor="cb-rd" className="sm:col-span-2">
                <div className="flex gap-2">
                  <Input id="cb-rd" type="date" disabled={locked} value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
                  <Input aria-label="Return time" type="time" disabled={locked} value={returnTime} onChange={(e) => setReturnTime(e.target.value)} className="w-36" />
                </div>
              </Field>
            </div>
          </Card>

          <Card className="flex flex-col gap-3 p-5">
            <CardHeader title="3 · Drivers" sub="Typed details are enough to book; the licence and ID are verified before hand-over." />
            {drivers.map((d, i) => (
              <div key={i} className="grid gap-2 rounded-[var(--radius-control)] bg-sunken p-2 sm:grid-cols-[minmax(0,1fr)_70px_120px_70px_32px]">
                <Input aria-label={`Driver ${i + 1} name`} placeholder={i === 0 ? 'Main driver' : `Driver ${i + 1}`} disabled={locked} value={d.name} onChange={(e) => setDriver(i, { name: e.target.value })} />
                <Input aria-label={`Driver ${i + 1} age`} inputMode="numeric" disabled={locked} value={d.age} onChange={(e) => setDriver(i, { age: e.target.value })} />
                <Select aria-label={`Driver ${i + 1} residency`} disabled={locked} value={d.resident ? 'yes' : 'no'} onChange={(e) => setDriver(i, { resident: e.target.value === 'yes' })}>
                  <option value="yes">Resident</option>
                  <option value="no">Visitor</option>
                </Select>
                <Input aria-label={`Driver ${i + 1} licence country`} maxLength={2} disabled={locked} value={d.licenceCountry} onChange={(e) => setDriver(i, { licenceCountry: e.target.value.toUpperCase() })} />
                {i > 0 && !locked ? (
                  <button type="button" aria-label={`Remove driver ${i + 1}`} onClick={() => setDrivers((ds) => ds.filter((_, j) => j !== i))} className="grid size-8 place-items-center rounded-lg text-fg-2 hover:bg-surface"><Trash2 className="size-4" /></button>
                ) : <span />}
              </div>
            ))}
            {!locked && drivers.length < 6 && (
              <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} className="self-start" onClick={() => setDrivers((ds) => [...ds, { name: '', age: '30', resident: true, licenceCountry: country }])}>Add a driver</Button>
            )}
            {(extras.length > 0 || protection.length > 0) && (
              <div className="grid gap-3 sm:grid-cols-2">
                {extras.map((e) => (
                  <label key={e.code} className="flex items-center justify-between gap-2 text-sm">
                    <span>{e.label}</span>
                    <Input aria-label={`${e.label} quantity`} inputMode="numeric" disabled={locked} value={String(chosen[e.code] ?? 0)} onChange={(ev) => setChosen((c) => ({ ...c, [e.code]: Math.max(0, Math.min(10, Number(ev.target.value) || 0)) }))} className="w-14 text-center" />
                  </label>
                ))}
                <Field label="Protection" htmlFor="cb-prot" className="sm:col-span-2">
                  <Select id="cb-prot" disabled={locked} value={prot} onChange={(e) => setProt(e.target.value)}>
                    <option value="">None</option>
                    {protection.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
                  </Select>
                </Field>
              </div>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-4 lg:sticky lg:top-6 lg:self-start" aria-live="polite">
          <Card className="flex flex-col gap-3 p-5" data-testid="counter-quote">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-fg">{quote ? `${quote.className} · ${quote.days} day${quote.days === 1 ? '' : 's'}` : 'Price'}</h2>
              {quote && (quote.free === 0
                ? <Pill tone="danger">No car left</Pill>
                : <Pill tone={decisionTone}>{quote.decision === 'deny' ? 'Not allowed' : quote.decision === 'approval' ? 'Needs approval' : 'Allowed'}</Pill>)}
            </div>
            {quoteError && <Notice kind="danger">{quoteError}</Notice>}
            {quote?.free === 0 && <Notice kind="danger" data-testid="sold-out">No {quote.className} car is free for these dates. Pick other dates or another class.</Notice>}
            {quote && quote.free !== null && quote.free > 0 && quote.free <= 2 && <p className="text-[13px] text-warning-fg">Only {quote.free} car{quote.free === 1 ? '' : 's'} left in this class for these dates.</p>}
            {quote && (
              <>
                <table className="w-full text-sm">
                  <tbody>
                    {quote.lines.map((l, i) => (
                      <tr key={i} className="border-b border-subtle last:border-0"><td className="py-1.5">{l.label}</td><td className="mono py-1.5 text-end">{l.amount}</td></tr>
                    ))}
                  </tbody>
                </table>
                <div className="flex items-baseline justify-between"><span className="text-fg-2">Total{quote.taxInclusive ? ' (VAT included)' : ''}</span><span className="mono text-lg font-semibold text-fg" data-testid="counter-total">{quote.total}</span></div>
                <div className="flex items-baseline justify-between text-[13px] text-fg-2"><span>Deposit, held at pickup</span><span className="mono">{quote.deposit}</span></div>
                {quote.denies.map((d, i) => <Notice key={i} kind="danger">{d}</Notice>)}
                {quote.approvals.map((a, i) => <Notice key={i} kind="warning">{a}</Notice>)}
                {quote.requirements.length > 0 && (
                  <p className="text-[13px] text-fg-2">Before hand-over: {quote.requirements.map((r) => `${r.label} (${r.who.toLowerCase()})`).join(', ')}</p>
                )}
              </>
            )}
            {!held ? (
              <>
                <Button pending={pending} disabled={!customer || !quote || quote.decision === 'deny' || quote.free === 0} onClick={hold}>Hold car</Button>
                {!customer && <p className="text-center text-[13px] text-fg-2">Pick or add the customer to hold the car.</p>}
                {customer && quote?.decision === 'deny' && <p className="text-center text-[13px] text-danger-fg">This booking is not allowed (see above).</p>}
              </>
            ) : !outcome ? (
              <div className="flex flex-col gap-2">
                <Notice kind="info">{held.number} is held. Confirm to lock the price and terms.</Notice>
                <div className="flex gap-2">
                  <Button className="flex-1" pending={pending} onClick={confirm}>Confirm</Button>
                  <Button variant="secondary" disabled={pending} onClick={release}>Release</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2" data-testid="counter-outcome">
                {outcome.status === 'confirmed' ? (
                  <Notice kind="success"><span className="inline-flex items-center gap-1.5"><Check className="size-4" /> {held.number} confirmed. Terms are locked.</span></Notice>
                ) : (
                  <Notice kind="warning">{held.number} needs a manager’s approval: {outcome.reasons?.join(' · ')}. It is waiting in Approvals.</Notice>
                )}
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => router.push(`/${slug}/reservations/${held.id}`)}>Open booking</Button>
                  <Button variant="ghost" icon={<Search className="size-4" />} onClick={() => { setHeld(null); setOutcome(null); setCustomer(null); setQ(''); startedAt.current = Date.now(); }}>Next customer</Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    </main>
  );
}
