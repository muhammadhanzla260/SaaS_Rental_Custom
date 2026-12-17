'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { useState, useTransition, type FormEvent } from 'react';
import { AuthTabs } from './auth-tabs';
import { PasswordField, passwordOk } from './password-field';
import { Button, Checkbox, cx, Field, Input, Notice } from '@rental/ui';
import { fill, type AuthCopy } from './copy';
import type { AuthActionResult, AuthChoice } from './types';

/** Sign-up screen 1: what you rent, email, password. Nothing technical (DR-02). */
export function StartForm({ copy, email: initialEmail, choice, register }: {
  copy: AuthCopy; email: string;
  /** A required choice the app asks on this screen (events: what the business rents out). None: not asked. */
  choice?: AuthChoice;
  /** Creates the login and mails the code (the app's server action); returns where to go next. */
  register: (input: { email: string; password: string; acceptTerms: boolean; choice?: string; website: string }) => Promise<AuthActionResult<{ href: string }>>;
}) {
  const router = useRouter();
  // Nothing is preselected unless the link said so: the choice is never guessed.
  const [picked, setPicked] = useState<string | null>(choice?.initial ?? null);
  const pick = (id: string) => { setPicked(id); setErrors(({ choice: _c, ...rest }) => rest); };
  const query = choice && picked ? `${choice.param}=${encodeURIComponent(picked)}` : '';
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
    if (choice && !picked) local.choice = choice.required;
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
      const r = await register({ email, password, acceptTerms, choice: picked ?? undefined, website });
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
      <AuthTabs current="register" query={query} labels={copy} />
      <h1 className="font-display text-[32px] font-extrabold leading-tight tracking-[-0.02em] text-fg sm:text-[38px]">{copy.trialTitle}</h1>
      <p className="mt-2 text-base text-fg-2">{copy.trialSub}</p>
      {error && <Notice kind="danger" className="mt-5">{error}</Notice>}

      {choice && (
        <fieldset className="mt-6" data-testid={`register-${choice.name}`} aria-describedby={errors.choice ? 'register-choice-error' : undefined}>
          <legend className="mb-2 text-sm font-semibold text-fg">{choice.legend}</legend>
          <div className="grid grid-cols-2 gap-2">
            {choice.options.map(({ value: id, label, sub }, i) => (
              <label key={id} className={cx('flex min-h-11 cursor-pointer flex-col rounded-xl border-[1.5px] px-4 py-3 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent', picked === id ? 'border-fg bg-surface-2' : errors.choice ? 'border-danger' : 'border-line')}>
                <input type="radio" name={choice.name} value={id} checked={picked === id} onChange={() => pick(id)} required aria-invalid={i === 0 && !!errors.choice} className="sr-only" />
                <span className="font-semibold text-fg">{label}</span>
                <span className="text-sm text-fg-2">{sub}</span>
              </label>
            ))}
          </div>
          {choice.link && (
            <a href={choice.link.href} className="mt-2 flex min-h-11 flex-col rounded-xl border-[1.5px] border-line px-4 py-3 transition-colors hover:border-fg" data-testid="register-property">
              <span className="font-semibold text-fg">{choice.link.label} →</span>
              <span className="text-sm text-fg-2">{choice.link.sub}</span>
            </a>
          )}
          {errors.choice && <p id="register-choice-error" className="mt-1.5 text-xs font-medium text-danger" role="alert">{errors.choice}</p>}
        </fieldset>
      )}

      <div className="mt-6 flex flex-col gap-5">
        <Field label={copy.email} htmlFor="r-email" error={errors.email}>
          <Input id="r-email" type="email" inputMode="email" autoComplete="email" dir="ltr" placeholder={copy.emailPlaceholder} value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!errors.email} className="h-12 text-base" />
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
            <a href="/terms" target="_blank" rel="noopener" className="inline-flex min-h-11 min-w-11 items-center justify-center font-medium text-accent-text underline">{copy.terms}</a>
            {between}
            <a href="/privacy" target="_blank" rel="noopener" className="inline-flex min-h-11 items-center font-medium text-accent-text underline">{copy.privacy}</a>
            {privacyAfter}
          </Checkbox>
          {errors.acceptTerms && <p className="mt-1.5 text-xs font-medium text-danger" role="alert">{errors.acceptTerms}</p>}
        </div>
      </div>

      <Button type="submit" size="lg" className="mt-7 w-full" pending={pending} data-testid="register-continue">
        {copy.continue} <ArrowRight className="size-4 rtl:rotate-180" />
      </Button>
      <p className="mt-6 text-center text-[15px] text-fg-2">
        {copy.haveAccount} <Link href={`/sign-in${query ? `?${query}` : ''}`} className="inline-flex min-h-11 items-center font-semibold text-accent-text underline underline-offset-2">{copy.signIn}</Link>
      </p>
    </form>
  );
}
