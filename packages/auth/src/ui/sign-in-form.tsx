'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Mail, ShieldCheck } from 'lucide-react';
import { useEffect, useState, useTransition, type FormEvent } from 'react';
import { safeNextPath } from '@rental/kernel';
import { AuthTabs } from './auth-tabs';
import { PasswordField } from './password-field';
import { Button, Field, Input, Notice } from '@rental/ui';
import { fill, type AuthCopy } from './copy';
import { authClient } from './client-instance';

type Step = 'email' | 'password' | 'code' | 'link-sent' | 'reset-sent';
const LAST_EMAIL = 'rh:last-email';
const RESEND_AFTER = 30;

/**
 * Sign in (DR-06 to DR-10, DR-13): email, then password or a one-time link, then the authenticator code
 * if two-step verification is on. An account whose email was never confirmed goes to the code screen.
 */
/** Set when a tenant or owner comes from their portal or invite (QA DR-14): the managing business, no sign-up pitch. */
export type PortalSignIn = { kind: 'tenant' | 'owner'; business: string };

export function SignInForm({ copy, next, email: initialEmail, linkError, expired, query = '', landing, portal = null }: {
  copy: AuthCopy; next: string | null; email: string; linkError: string | null; expired: boolean;
  /** Carried to the other auth screens (events: vertical=cars). */
  query?: string;
  /** Where a signed-in person goes next (the app's server action). */
  landing: (next: string | null) => Promise<string>;
  portal?: PortalSignIn | null;
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(linkError ? copy.linkBroken : null);
  const [code, setCode] = useState('');
  const [useBackup, setUseBackup] = useState(false);
  const [trustDevice, setTrustDevice] = useState(false);
  const [wait, setWait] = useState(0);
  const [pending, start] = useTransition();

  // Remember the last email on this device, so a returning user types nothing.
  useEffect(() => {
    if (initialEmail) return;
    try {
      const e = localStorage.getItem(LAST_EMAIL);
      // Selected, so typing another address replaces it (switching accounts).
      if (e) {
        setEmail(e);
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#si-email')?.select());
      }
    } catch {
      /* private mode */
    }
  }, [initialEmail]);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const done = async () => {
    try {
      localStorage.setItem(LAST_EMAIL, email.trim());
    } catch {
      /* private mode */
    }
    router.push(await landing(next));
    router.refresh();
  };

  const toPassword = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError(copy.badEmail);
      return;
    }
    setError(null);
    setStep('password');
  };

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await authClient.signIn.email({ email: email.trim(), password });
      if (r.error) {
        // Email never confirmed: a fresh code was mailed; finish on the code screen.
        if (r.error.status === 403) {
          router.push(`/verify-email?email=${encodeURIComponent(email.trim())}${next ? `&next=${encodeURIComponent(next)}` : ''}${query ? `&${query}` : ''}`);
          return;
        }
        setError(r.error.status === 429 ? r.error.message || 'Too many attempts. Wait a few minutes and try again.' : copy.wrongPassword);
        return;
      }
      if (r.data && 'twoFactorRedirect' in r.data && r.data.twoFactorRedirect) {
        setPassword('');
        setStep('code');
        return;
      }
      await done();
    });
  };

  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const clean = useBackup ? code.trim() : code.replace(/\D/g, '');
      const r = useBackup ? await authClient.twoFactor.verifyBackupCode({ code: clean, trustDevice }) : await authClient.twoFactor.verifyTotp({ code: clean, trustDevice });
      if (r.error) {
        setError(r.error.status === 429 ? 'Too many attempts. Wait a minute and try again.' : useBackup ? 'That backup code is not valid or was already used.' : 'That code is not right. Check that the time on your phone is set automatically, then try the newest code.');
        return;
      }
      await done();
    });
  };

  const sendLink = () =>
    start(async () => {
      setError(null);
      const callbackURL = safeNextPath(next) ?? '/';
      const r = await authClient.signIn.magicLink({ email: email.trim(), callbackURL, errorCallbackURL: '/sign-in?error=link' });
      // Never reveal whether an account exists.
      if (r.error && r.error.status === 429) {
        setError('Too many requests. Wait a minute and try again.');
        return;
      }
      setWait(RESEND_AFTER);
      setStep('link-sent');
    });

  const sendReset = () =>
    start(async () => {
      setError(null);
      await authClient.requestPasswordReset({ email: email.trim(), redirectTo: '/reset-password' });
      setWait(RESEND_AFTER);
      setStep('reset-sent');
    });

  const title = 'font-display text-[32px] font-extrabold leading-tight tracking-[-0.02em] text-fg sm:text-[38px]';

  return (
    <div className="anim-rise">
      {step === 'email' && (
        <form onSubmit={toPassword} noValidate>
          {!portal && <AuthTabs current="sign-in" query={query} labels={copy} />}
          <h1 className={title} data-testid="sign-in-title">{portal ? (portal.kind === 'tenant' ? 'Tenant sign in' : 'Owner sign in') : copy.signInTitle}</h1>
          <p className="mt-2 text-base text-fg-2">{portal ? `For your ${portal.kind === 'tenant' ? 'home' : 'properties'} managed by ${portal.business}. Enter your email to continue.` : copy.signInSub}</p>
          {expired && !error && <Notice kind="info" className="mt-5">{copy.expired}</Notice>}
          {error && <Notice kind="danger" className="mt-5">{error}</Notice>}
          <Field label={copy.email} htmlFor="si-email" className="mt-7">
            <Input id="si-email" type="email" autoComplete="username" autoFocus inputMode="email" dir="ltr" placeholder={copy.emailPlaceholder} value={email} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setEmail(e.target.value)} className="h-12 text-base" />
          </Field>
          <Button type="submit" size="lg" className="mt-5 w-full">
            {copy.continue} <ArrowRight className="size-4 rtl:rotate-180" />
          </Button>
          {portal ? (
            <p className="mt-8 text-sm text-fg-2" data-testid="portal-help">First time here? Open the invitation email from {portal.business} and use its link to set up your sign in. No account yet, or a problem signing in? Contact {portal.business}.</p>
          ) : (
            <>
              <p className="mt-8 text-[15px] text-fg">
                {copy.newBusiness}{' '}
                <Link href={`/register${query ? `?${query}` : ''}`} className="inline-block py-2 font-semibold text-accent-text underline underline-offset-2">
                  {copy.startTrial}
                </Link>
              </p>
              <p className="mt-2 text-sm text-fg-2">{copy.invited}</p>
            </>
          )}
        </form>
      )}

      {step === 'password' && (
        <form onSubmit={signIn}>
          <button type="button" onClick={() => setStep('email')} className="mb-5 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-fg-2 hover:text-fg">
            <ArrowLeft className="size-4 rtl:rotate-180" /> <span dir="ltr">{email}</span>
          </button>
          <h1 className={title}>{copy.welcomeBack}</h1>
          <p className="mt-2 text-base text-fg-2">{copy.passwordOrLink}</p>
          {error && <Notice kind="danger" className="mt-5">{error}</Notice>}
          <input type="email" autoComplete="username" value={email} readOnly hidden />
          <Field label={copy.password} htmlFor="si-pass" className="mt-7">
            <PasswordField id="si-pass" value={password} onChange={setPassword} copy={copy} autoFocus />
          </Field>
          <Button type="submit" size="lg" className="mt-5 w-full" pending={pending} disabled={!password}>
            {copy.signIn} <ArrowRight className="size-4 rtl:rotate-180" />
          </Button>
          <button type="button" onClick={sendReset} disabled={pending} className="mt-3 inline-flex min-h-11 items-center text-[15px] font-semibold text-accent-text hover:underline">
            {copy.forgot}
          </button>
          <div className="my-5 flex items-center gap-3 text-sm text-fg-2">
            <span className="h-px flex-1 bg-subtle" />
            {copy.or}
            <span className="h-px flex-1 bg-subtle" />
          </div>
          <Button variant="secondary" size="lg" className="w-full" icon={<Mail className="size-4" />} onClick={sendLink} disabled={pending}>
            {copy.emailLink}
          </Button>
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={verifyCode}>
          <div className="anim-pop mb-6 grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent-text">
            <ShieldCheck className="size-6" />
          </div>
          <h1 className={title}>Two-step verification</h1>
          <p className="mt-2 text-base text-fg-2">
            {useBackup ? 'Enter one of the backup codes you saved. Each works once.' : 'Enter the 6-digit code from your authenticator app.'}
          </p>
          {error && <Notice kind="danger" className="mt-5">{error}</Notice>}
          <Field label={useBackup ? 'Backup code' : 'Code'} htmlFor="si-code" className="mt-7">
            <Input id="si-code" autoFocus autoComplete="one-time-code" inputMode={useBackup ? 'text' : 'numeric'} maxLength={useBackup ? 24 : 7} dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} mono className="h-12 text-lg tracking-[0.2em]" />
          </Field>
          <label className="mt-4 flex min-h-11 items-center gap-2 text-sm text-fg-2">
            <input type="checkbox" checked={trustDevice} onChange={(e) => setTrustDevice(e.target.checked)} className="size-5 accent-[var(--accent)]" />
            Trust this device for 30 days
          </label>
          <Button type="submit" size="lg" className="mt-3 w-full" pending={pending} disabled={useBackup ? code.trim().length < 6 : code.replace(/\D/g, '').length !== 6}>
            Verify <ArrowRight className="size-4 rtl:rotate-180" />
          </Button>
          <button type="button" onClick={() => { setUseBackup((v) => !v); setCode(''); setError(null); }} className="mt-4 inline-flex min-h-11 items-center text-sm font-semibold text-accent-text hover:underline">
            {useBackup ? 'Use the authenticator app instead' : 'Lost your phone? Use a backup code'}
          </button>
        </form>
      )}

      {(step === 'link-sent' || step === 'reset-sent') && (
        <div>
          <div className="anim-pop mb-6 grid size-14 place-items-center rounded-2xl bg-success-bg text-success">
            <Mail className="size-6" />
          </div>
          <h1 className={title}>{copy.checkEmail}</h1>
          <p className="mt-3 text-base text-fg-2">{fill(step === 'link-sent' ? copy.linkSent : copy.resetSent, { email })}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button variant="secondary" onClick={step === 'link-sent' ? sendLink : sendReset} disabled={wait > 0 || pending}>
              {wait > 0 ? fill(copy.resendIn, { s: wait }) : copy.resend}
            </Button>
            <Button variant="secondary" onClick={() => setStep('email')}>
              {copy.back}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
