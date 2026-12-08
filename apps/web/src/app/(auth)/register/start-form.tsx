'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { useState, useTransition, type FormEvent } from 'react';
import { AuthTabs } from '@/components/auth/auth-tabs';
import { PasswordField, passwordOk } from '@/components/auth/password-field';
import { Button, Checkbox, cx, Field, Input, Notice } from '@/components/kit';
import { fill, type AuthCopy } from '@/lib/auth-copy';
import { registerStartAction } from '@/server/actions/auth';

/** Sign-up screen 1: what you rent, email, password. Nothing technical (DR-02). */
export function StartForm({ copy, vertical, email: initialEmail, chooseVertical = true }: { copy: AuthCopy; vertical: 'cars' | 'events' | null; email: string; chooseVertical?: boolean }) {
  const router = useRouter();
  // Nothing is preselected unless the link said so: what they rent decides which app opens (never guessed).
  const [rents, setRents] = useState<'cars' | 'events' | null>(vertical);
  const pickRents = (id: 'cars' | 'events') => { setRents(id); setErrors(({ rents: _r, ...rest }) => rest); };
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [website, setWebsite] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const local: Record<string, string> = {};
    if (!rents) local.rents = copy.chooseRent;
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) local.email = copy.badEmail;
    if (!passwordOk(password)) local.password = `${copy.pwRules}: ${copy.pwLen}, ${copy.pwMix}, ${copy.pwCase}.`;
    if (!acceptTerms) local.acceptTerms = fill(copy.agree, { terms: copy.terms, privacy: copy.privacy });
    setErrors(local);
    if (Object.keys(local).length) {
      setError(null);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    start(async () => {
      setError(null);
      const r = await registerStartAction({ email, password, acceptTerms, rents: rents ?? undefined, website });
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        setError(r.error);
        return;
      }
      router.push(r.data!.href);
    });
  };

  const [termsBefore, termsAfter] = copy.agree.split('{terms}');
  const [, privacyAfter] = (termsAfter ?? '').split('{privacy}');
  const between = (termsAfter ?? '').split('{privacy}')[0];

  return (
    <form onSubmit={submit} noValidate className="anim-rise">
      <AuthTabs current="register" vertical={rents} labels={copy} />
      <h1 className="font-display text-[32px] font-extrabold leading-tight tracking-[-0.02em] text-fg sm:text-[38px]">{copy.trialTitle}</h1>
      <p className="mt-2 text-base text-fg-2">{copy.trialSub}</p>
      {error && <Notice kind="danger" className="mt-5">{error}</Notice>}

      {chooseVertical && (
        <fieldset className="mt-6" data-testid="register-rents" aria-describedby={errors.rents ? 'register-rents-error' : undefined}>
          <legend className="mb-2 text-sm font-semibold text-fg">{copy.whatRent}</legend>
          <div className="grid grid-cols-2 gap-2">
            {([['events', copy.rentsEvents, copy.rentsEventsSub], ['cars', copy.rentsCars, copy.rentsCarsSub]] as const).map(([id, label, sub], i) => (
              <label key={id} className={cx('flex min-h-11 cursor-pointer flex-col rounded-xl border-[1.5px] px-4 py-3 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent', rents === id ? 'border-fg bg-surface-2' : errors.rents ? 'border-danger' : 'border-line')}>
                <input type="radio" name="rents" value={id} checked={rents === id} onChange={() => pickRents(id)} required aria-invalid={i === 0 && !!errors.rents} className="sr-only" />
                <span className="font-semibold text-fg">{label}</span>
                <span className="text-sm text-fg-2">{sub}</span>
              </label>
            ))}
          </div>
          {errors.rents && <p id="register-rents-error" className="mt-1.5 text-xs font-medium text-danger" role="alert">{errors.rents}</p>}
        </fieldset>
      )}

      <div className="mt-6 flex flex-col gap-5">
        <Field label={copy.email} htmlFor="r-email" error={errors.email}>
          <Input id="r-email" type="email" inputMode="email" autoComplete="email" autoFocus dir="ltr" placeholder={copy.emailPlaceholder} value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!errors.email} className="h-12 text-base" />
        </Field>
        <Field label={copy.password} htmlFor="r-pass" error={errors.password}>
          <PasswordField id="r-pass" value={password} onChange={setPassword} copy={copy} isNew invalid={!!errors.password} />
        </Field>
        {/* Bots fill every field; people never see this one. */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
          <label htmlFor="r-website">Website</label>
          <input id="r-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </div>
        <div>
          <Checkbox checked={acceptTerms} onChange={setAcceptTerms} invalid={!!errors.acceptTerms}>
            {termsBefore}
            <a href="/terms" target="_blank" rel="noopener" className="inline-block py-2 font-medium text-accent-text underline">{copy.terms}</a>
            {between}
            <a href="/privacy" target="_blank" rel="noopener" className="inline-block py-2 font-medium text-accent-text underline">{copy.privacy}</a>
            {privacyAfter}
          </Checkbox>
          {errors.acceptTerms && <p className="mt-1.5 text-xs font-medium text-danger" role="alert">{errors.acceptTerms}</p>}
        </div>
      </div>

      <Button type="submit" size="lg" className="mt-7 w-full" pending={pending} data-testid="register-continue">
        {copy.continue} <ArrowRight className="size-4 rtl:rotate-180" />
      </Button>
      <p className="mt-6 text-center text-[15px] text-fg-2">
        {copy.haveAccount} <Link href={`/sign-in${rents ? `?vertical=${rents}` : ''}`} className="inline-block py-2 font-semibold text-accent-text underline underline-offset-2">{copy.signIn}</Link>
      </p>
    </form>
  );
}
