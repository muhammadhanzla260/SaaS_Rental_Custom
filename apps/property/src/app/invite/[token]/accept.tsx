'use client';

import { useState, useTransition } from 'react';
import { PasswordField, passwordOk, type AuthCopy } from '@rental/auth/ui';
import { Button, Checkbox, Field, Input } from '@rental/ui';
import { acceptTeamInviteAction, createTeamAccountAction } from '@/server/actions/team';

/** Join through an invitation: accept when signed in, or create a login with the same rules as sign-up (QA DR-PC-04). */
export function AcceptTeamInvite({ token, mode, defaultName, copy }: { token: string; mode: 'accept' | 'create'; defaultName: string; copy: AuthCopy }) {
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [pending, start] = useTransition();
  const [termsBefore, termsAfter] = copy.agree.split('{terms}');
  const [between, privacyAfter] = (termsAfter ?? '').split('{privacy}');
  return (
    <form className="mt-6 flex flex-col gap-3" data-testid="team-accept" noValidate onSubmit={(e) => {
      e.preventDefault();
      if (pending) return;
      const f = new FormData(e.currentTarget);
      if (mode === 'create') {
        if (String(f.get('name') ?? '').trim().length < 2) return setError('Enter your name.');
        if (!passwordOk(password)) return setError('Your password needs at least 8 characters, a number or a symbol, and a capital letter.');
        if (!acceptTerms) return setError('Please agree to the Terms and Privacy Policy.');
      }
      start(async () => {
        const r = mode === 'accept' ? await acceptTeamInviteAction(token) : await createTeamAccountAction(token, { name: f.get('name'), password, acceptTerms });
        if (r.ok) window.location.assign(r.data!.href);
        else setError(Object.values(r.fieldErrors ?? {})[0] || r.error || 'Check the values and try again.');
      });
    }}>
      {mode === 'create' && (
        <>
          <Field label="Your name" htmlFor="name"><Input id="name" name="name" defaultValue={defaultName} required autoComplete="name" /></Field>
          <Field label="Choose a password" htmlFor="password">
            <PasswordField id="password" value={password} onChange={setPassword} copy={copy} isNew />
          </Field>
          <Checkbox checked={acceptTerms} onChange={setAcceptTerms}>
            {termsBefore}
            <a href="/terms" target="_blank" rel="noopener" className="font-medium text-accent-text underline">{copy.terms}</a>
            {between}
            <a href="/privacy" target="_blank" rel="noopener" className="font-medium text-accent-text underline">{copy.privacy}</a>
            {privacyAfter}
          </Checkbox>
        </>
      )}
      {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
      <Button type="submit" size="lg" pending={pending}>{mode === 'accept' ? 'Join the workspace' : 'Create my login and join'}</Button>
    </form>
  );
}
