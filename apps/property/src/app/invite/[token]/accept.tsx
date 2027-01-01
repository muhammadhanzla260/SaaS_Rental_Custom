'use client';

import { useState, useTransition } from 'react';
import { Button, Field, Input } from '@rental/ui';
import { acceptTeamInviteAction, createTeamAccountAction } from '@/server/actions/team';

export function AcceptTeamInvite({ token, mode, defaultName }: { token: string; mode: 'accept' | 'create'; defaultName: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form className="mt-6 flex flex-col gap-3" data-testid="team-accept" onSubmit={(e) => {
      e.preventDefault();
      if (pending) return;
      const f = new FormData(e.currentTarget);
      start(async () => {
        const r = mode === 'accept' ? await acceptTeamInviteAction(token) : await createTeamAccountAction(token, { name: f.get('name'), password: f.get('password') });
        if (r.ok) window.location.assign(r.data!.href);
        else setError(Object.values(r.fieldErrors ?? {})[0] || r.error || 'Check the values and try again.');
      });
    }}>
      {mode === 'create' && (
        <>
          <Field label="Your name" htmlFor="name"><Input id="name" name="name" defaultValue={defaultName} required autoComplete="name" /></Field>
          <Field label="Choose a password" htmlFor="password"><Input id="password" name="password" type="password" required autoComplete="new-password" /></Field>
        </>
      )}
      {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
      <Button type="submit" size="lg" pending={pending}>{mode === 'accept' ? 'Join the workspace' : 'Create my login and join'}</Button>
    </form>
  );
}
