'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Mail } from 'lucide-react';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Button, Field, Input, Notice } from '@rental/ui';
import { fill, type AuthCopy } from './copy';
import { authClient } from './client-instance';
import type { AuthActionResult } from './types';

const RESEND_AFTER = 30;

export function VerifyForm({ copy, email, query = '', next = null, resendCode }: {
  copy: AuthCopy; email: string;
  /** Carried to the other auth screens (events: vertical=cars). */
  query?: string;
  /** Where to go once confirmed (a same-site path, checked by the page), e.g. back to an invitation. Default: /register. */
  next?: string | null;
  /** Mails the code again (the app's server action). */
  resendCode: (email: string) => Promise<AuthActionResult>;
}) {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [wait, setWait] = useState(RESEND_AFTER);
  const [pending, start] = useTransition();
  const tried = useRef('');

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const verify = (value: string) =>
    start(async () => {
      setError(null);
      setInfo(null);
      const r = await authClient.emailOtp.verifyEmail({ email, otp: value });
      if (r.error) {
        setError(r.error.status === 429 || /attempt/i.test(r.error.message ?? '') ? copy.tooManyCodes : copy.badCode);
        return;
      }
      router.push(next ?? `/register${query ? `?${query}` : ''}`);
      router.refresh();
    });

  // Six digits typed or pasted: confirm at once (once per value).
  useEffect(() => {
    if (code.length === 6 && tried.current !== code) {
      tried.current = code;
      verify(code);
    }
  }, [code]); // eslint-disable-line react-hooks/exhaustive-deps

  const resend = () =>
    start(async () => {
      setError(null);
      await resendCode(email);
      setInfo(copy.codeSent);
      setCode('');
      tried.current = '';
      setWait(RESEND_AFTER);
    });

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (code.length === 6) verify(code); }} className="anim-rise" noValidate>
      <div className="anim-pop mb-6 grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent-text"><Mail className="size-6" /></div>
      <h1 className="font-display text-[32px] font-extrabold leading-tight tracking-[-0.02em] text-fg sm:text-[38px]">{copy.verifyTitle}</h1>
      <p className="mt-2 text-base text-fg-2">{fill(copy.verifySub, { email: '' })}<strong dir="ltr" className="text-fg">{email}</strong></p>
      {error && <Notice kind="danger" className="mt-5">{error}</Notice>}
      {info && <Notice kind="success" className="mt-5">{info}</Notice>}
      <Field label={copy.code} htmlFor="v-code" className="mt-7">
        <Input
          id="v-code"
          autoFocus
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          dir="ltr"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          mono
          className="h-14 text-center text-2xl tracking-[0.5em]"
          data-testid="verify-code"
        />
      </Field>
      <Button type="submit" size="lg" className="mt-5 w-full" pending={pending} disabled={code.length !== 6}>
        {copy.verify} <ArrowRight className="size-4 rtl:rotate-180" />
      </Button>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="secondary" onClick={resend} disabled={wait > 0 || pending}>
          {wait > 0 ? fill(copy.resendIn, { s: wait }) : copy.resend}
        </Button>
        <Link href={`/register?email=${encodeURIComponent(email)}${query ? `&${query}` : ''}`} className="inline-block py-2 text-sm font-semibold text-accent-text hover:underline">{copy.wrongEmail}</Link>
      </div>
      <p className="mt-6 text-sm text-fg-2">{copy.alreadyHave} <Link href={`/sign-in?email=${encodeURIComponent(email)}`} className="font-semibold text-accent-text underline">{copy.signIn}</Link></p>
    </form>
  );
}
