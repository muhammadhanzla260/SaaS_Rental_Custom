'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { PasswordField, passwordOk } from '@/components/auth/password-field';
import { Button, Field, Notice } from '@/components/kit';
import type { AuthCopy } from '@/lib/auth-copy';
import { authClient } from '@/lib/auth-client';

export function ResetForm({ token, invalid, copy }: { token: string | null; invalid: boolean; copy: AuthCopy }) {
  const router = useRouter();
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  if (invalid) {
    return (
      <div className="anim-rise">
        <h1 className="font-display text-[32px] font-extrabold tracking-[-0.02em] text-fg">This link has expired</h1>
        <p className="mt-2 text-fg-2">Reset links work once and expire after an hour. Ask for a new one on the sign-in page.</p>
        <Link href="/sign-in" className="mt-6 inline-flex min-h-11 items-center font-semibold text-accent-text underline">Ask for a new link</Link>
      </div>
    );
  }
  return (
    <form
      className="anim-rise"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          const r = await authClient.resetPassword({ newPassword: pw, token: token! });
          if (r.error) {
            setError(r.error.message ?? 'That link has expired. Ask for a new one.');
            return;
          }
          setDone(true);
          setTimeout(() => router.push('/sign-in'), 1200);
        });
      }}
    >
      <h1 className="font-display text-[32px] font-extrabold tracking-[-0.02em] text-fg">Choose a new password</h1>
      <p className="mt-2 text-fg-2">You will be signed out on your other devices.</p>
      {done ? (
        <Notice kind="success" className="mt-6">Password changed. Taking you to sign in…</Notice>
      ) : (
        <>
          {error && <Notice kind="danger" className="mt-5">{error}</Notice>}
          <Field label="New password" htmlFor="rp-pass" className="mt-7">
            <PasswordField id="rp-pass" value={pw} onChange={setPw} copy={copy} isNew autoFocus />
          </Field>
          <Button type="submit" size="lg" className="mt-6 w-full" pending={pending} disabled={!passwordOk(pw)}>Save password</Button>
        </>
      )}
    </form>
  );
}
