'use client';
import { useState, useTransition } from 'react';
import { Button, Field, Input, Notice, Select } from '@rental/ui';
import { createWorkspaceAction } from '@/server/actions/auth';

/** While typing a dash may end the address; the ends are trimmed when the field is left (and from a business name). */
const slugTyping = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40);
const slugOf = (s: string) => slugTyping(s).replace(/-+$/, '');

/** Sign-up screen 3: the business name, its address and its country (asked, never guessed). */
export function WorkspaceForm({ countries, email }: { countries: { code: string; name: string }[]; email: string }) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [country, setCountry] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const r = await createWorkspaceAction({ name, slug: slugOf(slug), country, timezone });
      if (r.ok) { window.location.assign(r.data!.href); return; }
      setError(r.error);
      setFields(r.fieldErrors ?? {});
    });
  };

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <div>
        <h1 className="font-display text-2xl font-bold">Your business</h1>
        <p className="mt-1 text-sm text-fg-2">Signed in as {email}.</p>
      </div>
      <Field label="Business name" htmlFor="ws-name" error={fields.name}>
        <Input id="ws-name" value={name} required invalid={!!fields.name} onChange={(e) => { setName(e.target.value); if (!slugTouched) setSlug(slugOf(e.target.value)); }} />
      </Field>
      <Field label="Workspace address" htmlFor="ws-slug" error={fields.slug}>
        <Input id="ws-slug" mono value={slug} required invalid={!!fields.slug} onChange={(e) => { setSlugTouched(true); setSlug(slugTyping(e.target.value)); }} onBlur={() => setSlug(slugOf(slug))} />
      </Field>
      <Field label="Country" htmlFor="ws-country" error={fields.country}>
        <Select id="ws-country" value={country} required invalid={!!fields.country} onChange={(e) => setCountry(e.target.value)}>
          <option value="">Choose your country</option>
          {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
        </Select>
      </Field>
      {error && <Notice kind="danger">{error}</Notice>}
      <Button type="submit" disabled={pending || !name || !slug || !country}>{pending ? 'Creating…' : 'Create workspace'}</Button>
    </form>
  );
}
