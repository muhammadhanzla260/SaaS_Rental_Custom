'use client';

import { useState, useTransition } from 'react';
import { Button } from '@/components/kit/core';
import { Field, Input } from '@/components/kit/forms';
import { acceptOwnerInviteAction, createOwnerAccountAction } from '@/server/actions/owner-portal';

export function Accept({ token, mode, defaultName }: { token: string; mode: 'accept' | 'create'; defaultName: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form className="mt-6 flex flex-col gap-3" data-testid="owner-accept" onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      start(async () => {
        const r = mode === 'accept' ? await acceptOwnerInviteAction(token) : await createOwnerAccountAction(token, { name: f.get('name'), password: f.get('password') });
        if (r.ok) window.location.assign(r.data!.href);
        else setError(r.error || Object.values(r.fieldErrors ?? {})[0] || 'Check the values and try again.');
      });
    }}>
      {mode === 'create' && (
        <>
          <Field label="Your name" htmlFor="name"><Input id="name" name="name" defaultValue={defaultName} required autoComplete="name" /></Field>
          <Field label="Choose a password" htmlFor="password"><Input id="password" name="password" type="password" required autoComplete="new-password" /></Field>
        </>
      )}
      {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
      <Button type="submit" size="lg" pending={pending}>{mode === 'accept' ? 'Open my owner account' : 'Create my account'}</Button>
    </form>
  );
}
