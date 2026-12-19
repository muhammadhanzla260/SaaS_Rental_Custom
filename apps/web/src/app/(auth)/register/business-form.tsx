'use client';

import { PROPERTY_CHOICE } from '@/components/auth/property-choice';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { useEffect, useState, useTransition, type FormEvent } from 'react';
import { SIGNUP_COUNTRIES, slugify } from '@rental/core';
import { AffixInput, Button, cx, Field, Input, Notice, Select } from '@rental/ui';
import { fill, type AuthCopy } from '@rental/auth/ui';
import { authClient } from '@/lib/auth-client';
import { registerBusinessAction } from '@/server/actions/auth';

const CAR_COUNTRIES = ['AE', 'QA', 'OM', 'US'];
const PHONE_HINT: Record<string, string> = { AE: '+971 50 123 4567', QA: '+974 3312 3456', OM: '+968 9123 4567', US: '+1 512 555 0100', GB: '+44 20 7946 0000', CA: '+1 416 555 0100' };
const TZ_COUNTRY: Record<string, string> = {
  'Asia/Dubai': 'AE', 'Asia/Qatar': 'QA', 'Asia/Muscat': 'OM', 'Europe/London': 'GB', 'America/Toronto': 'CA', 'America/Vancouver': 'CA',
};

/** Sign-up screen 3: the business. The web address is made from the name; "Change" opens it (DR-02, DR-11). */
export function BusinessForm({ copy, domain, vertical: initial, signedIn, chooseVertical = false }: { copy: AuthCopy; domain: string; vertical: 'cars' | 'events' | null; signedIn: { name: string; email: string }; chooseVertical?: boolean }) {
  const router = useRouter();
  // What they rent decides which app the workspace becomes, so it is always asked here and never guessed.
  // It is preselected only when the person already chose it on the first screen (carried in the link).
  const [vertical, setVertical] = useState<'cars' | 'events' | null>(initial);
  const countries = vertical === 'cars' ? SIGNUP_COUNTRIES.filter((c) => CAR_COUNTRIES.includes(c.code)) : SIGNUP_COUNTRIES;
  const [v, setV] = useState({ businessName: '', ownerName: signedIn.name.includes('@') || /^[a-z0-9._-]+$/.test(signedIn.name) ? '' : signedIn.name, phone: '', country: initial === 'cars' ? 'AE' : 'US', slug: '', city: '' });
  const pickVertical = (next: 'cars' | 'events') => {
    setVertical(next);
    setErrors(({ rents: _r, ...rest }) => rest);
    // A car business is set up for the UAE, Qatar, Oman or the US: move off a country it does not cover.
    if (next === 'cars' && !CAR_COUNTRIES.includes(v.country)) set('country', 'US');
  };
  const [editSlug, setEditSlug] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof typeof v>(k: K, val: (typeof v)[K]) => setV((x) => ({ ...x, [k]: val }));

  useEffect(() => {
    const c = TZ_COUNTRY[Intl.DateTimeFormat().resolvedOptions().timeZone];
    if (c && countries.some((x) => x.code === c)) set('country', c);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = (editSlug && v.slug) || slugify(v.businessName) || 'yourbusiness';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!vertical) {
      setErrors({ rents: copy.chooseRent });
      setError(null);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    start(async () => {
      setError(null);
      const r = await registerBusinessAction({ ...v, slug: editSlug ? v.slug : '', rents: vertical, deviceTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        setError(r.error);
        if (r.fieldErrors?.slug) setEditSlug(true);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
        return;
      }
      router.push(r.data!.href);
      router.refresh();
    });
  };

  const switchAccount = async () => {
    await authClient.signOut();
    router.replace('/sign-in');
    router.refresh();
  };

  return (
    <form onSubmit={submit} noValidate className="anim-rise">
      <h1 className="font-display text-[32px] font-extrabold leading-tight tracking-[-0.02em] text-fg sm:text-[38px]">{copy.businessTitle}</h1>
      <p className="mt-2 text-base text-fg-2">{vertical === 'cars' ? copy.businessSub : copy.businessSubEvents}</p>
      <p className="mt-3 text-sm text-fg-2">
        {fill(copy.signedInAs, { email: signedIn.email })}{' '}
        <button type="button" onClick={switchAccount} className="inline-block py-2 font-semibold text-accent-text underline-offset-2 hover:underline" data-testid="switch-account">{copy.useAnother}</button>
      </p>
      {error && <Notice kind="danger" className="mt-5">{error}</Notice>}

      {chooseVertical && (
        <fieldset className="mt-6" data-testid="business-rents" aria-describedby={errors.rents ? 'business-rents-error' : undefined}>
          <legend className="mb-2 text-sm font-semibold text-fg">{copy.whatRent}</legend>
          <div className="grid grid-cols-2 gap-2">
            {([['events', copy.rentsEvents, copy.rentsEventsSub], ['cars', copy.rentsCars, copy.rentsCarsSub]] as const).map(([id, label, sub], i) => (
              <label key={id} className={cx('flex min-h-11 cursor-pointer flex-col rounded-xl border-[1.5px] px-4 py-3 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent', vertical === id ? 'border-fg bg-surface-2' : errors.rents ? 'border-danger' : 'border-line')}>
                <input type="radio" name="rents" value={id} checked={vertical === id} onChange={() => pickVertical(id)} required aria-invalid={i === 0 && !!errors.rents} className="sr-only" />
                <span className="font-semibold text-fg">{label}</span>
                <span className="text-sm text-fg-2">{sub}</span>
              </label>
            ))}
          </div>
          <a href={PROPERTY_CHOICE.href} className="mt-2 flex min-h-11 flex-col rounded-xl border-[1.5px] border-line px-4 py-3 transition-colors hover:border-fg" data-testid="business-property">
            <span className="font-semibold text-fg">{PROPERTY_CHOICE.label} →</span>
            <span className="text-sm text-fg-2">{PROPERTY_CHOICE.sub}</span>
          </a>
          {errors.rents && <p id="business-rents-error" className="mt-1.5 text-xs font-medium text-danger" role="alert">{errors.rents}</p>}
        </fieldset>
      )}

      <div className="mt-6 flex flex-col gap-5">
        <Field label={copy.businessName} htmlFor="b-name" error={errors.businessName}>
          <Input id="b-name" autoFocus autoComplete="organization" value={v.businessName} onChange={(e) => set('businessName', e.target.value)} invalid={!!errors.businessName} className="h-12 text-base" />
        </Field>
        <Field label={copy.yourName} htmlFor="b-owner" error={errors.ownerName}>
          <Input id="b-owner" autoComplete="name" value={v.ownerName} onChange={(e) => set('ownerName', e.target.value)} invalid={!!errors.ownerName} className="h-12 text-base" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-[1fr_1.3fr]">
          <Field label={copy.country} htmlFor="b-country">
            <Select id="b-country" value={v.country} onChange={(e) => set('country', e.target.value)} className="h-12 text-base">
              {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label={copy.phone} htmlFor="b-phone" error={errors.phone}>
            <Input id="b-phone" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" placeholder={PHONE_HINT[v.country] ?? '+'} value={v.phone} onChange={(e) => set('phone', e.target.value)} invalid={!!errors.phone} className="h-12 text-base" />
          </Field>
        </div>
        {vertical === 'cars' && v.country === 'US' && (
          <Field label="City of your first branch" htmlFor="b-city" error={errors.city} hint="Where customers pick up cars. Add the street later in Settings.">
            <Input id="b-city" autoComplete="address-level2" placeholder="Los Angeles" value={v.city} onChange={(e) => set('city', e.target.value)} invalid={!!errors.city} className="h-12 text-base" />
          </Field>
        )}
        {editSlug ? (
          <Field label={copy.yourPage} htmlFor="b-slug" error={errors.slug} hint="Lowercase letters, numbers and dashes.">
            <div dir="ltr">
              <AffixInput id="b-slug" mono value={v.slug} suffix={`.${domain}`} invalid={!!errors.slug} autoComplete="off" spellCheck={false} className="h-12"
                onChange={(e) => set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40))} />
            </div>
          </Field>
        ) : (
          <p className="text-sm text-fg-2">
            {copy.yourPage}: <span dir="ltr" className="mono font-semibold text-fg">{preview}.{domain}</span>{' '}
            <button type="button" onClick={() => { setEditSlug(true); set('slug', preview === 'yourbusiness' ? '' : preview); }} className="inline-block py-2 font-semibold text-accent-text underline-offset-2 hover:underline">{copy.change}</button>
          </p>
        )}
      </div>

      <Button type="submit" size="lg" className="mt-7 w-full" pending={pending} data-testid="create-workspace">
        {copy.createWorkspace} <ArrowRight className="size-4 rtl:rotate-180" />
      </Button>
    </form>
  );
}
