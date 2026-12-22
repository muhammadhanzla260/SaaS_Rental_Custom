import type { ComponentProps, ReactNode } from 'react';
import { format, fromCents, money, toMajorString } from '@rental/kernel';
import { Field, Input, Select } from '@rental/ui';

export const usd = (n: number | string) => format(money(Number(n), 'USD'), 'en-US');
/** Cents as the value of a dollar input: 1250.50, never 1250.5 (QA AM-15). */
export const dollars = (n: number | string) => toMajorString(fromCents(Number(n), 'USD'));
/** Today where the business is, for form defaults. */
export const today = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
export const formRow = 'flex flex-wrap items-start gap-3 [&>button]:mt-[26px]';

export function Text({ label, name, hint, ...rest }: { label: string; name: string; hint?: string } & ComponentProps<typeof Input>) {
  return (
    <Field label={label} hint={hint} htmlFor={rest.id ?? name} className="w-52 [.stack_&]:w-full">
      <Input id={rest.id ?? name} name={name} required {...rest} />
    </Field>
  );
}

export function Choose({ label, name, id, defaultValue, required, children }: { label: string; name: string; id?: string; defaultValue?: string; required?: boolean; children: ReactNode }) {
  return (
    <Field label={label} htmlFor={id ?? name} className="w-44 [.stack_&]:w-full">
      <Select id={id ?? name} name={name} defaultValue={defaultValue} required={required}>{children}</Select>
    </Field>
  );
}

/** `fit` keeps a short table inside a phone screen; wide staff tables scroll instead. */
export function Table({ head, children, fit }: { head: string[]; children: ReactNode; fit?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className={`w-full text-sm ${fit ? 'max-sm:text-[13px] max-sm:[&_td]:px-1.5 max-sm:[&_th]:px-1.5' : 'min-w-[640px]'}`}>
        <thead>
          <tr className="border-b border-subtle text-[12px] uppercase tracking-wide text-fg-3">
            {head.map((h) => <th key={h} className="px-3 py-2 text-start font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="[&_td]:px-3 [&_td]:py-2 [&_tr]:border-b [&_tr]:border-subtle [&_tr:last-child]:border-0">{children}</tbody>
      </table>
    </div>
  );
}

type Query = Record<string, string | undefined>;
const withQuery = (base: string, q: Query, hash?: string) => {
  const s = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString();
  return `${base}${s ? `?${s}` : ''}${hash ? `#${hash}` : ''}`;
};

/**
 * A search box for a long list (a plain GET form, so it works without scripts). `keep` holds the other
 * lists' search and page on the same screen, so searching one does not reset the other.
 */
export function ListSearch({ base, name, value, placeholder, keep = {}, hash, testId }: { base: string; name: string; value: string; placeholder: string; keep?: Query; hash?: string; testId?: string }) {
  return (
    <form action={hash ? `${base}#${hash}` : base} method="get" role="search" className="flex flex-wrap items-center gap-2" data-testid={testId}>
      {Object.entries(keep).map(([k, v]) => v ? <input key={k} type="hidden" name={k} value={v} /> : null)}
      <label htmlFor={`${name}-search`} className="sr-only">{placeholder}</label>
      <Input id={`${name}-search`} name={name} type="search" defaultValue={value} placeholder={placeholder} className="w-60 max-sm:w-full" />
      <button type="submit" className="min-h-11 rounded-md border border-subtle px-3 text-sm font-semibold hover:bg-surface-2">Search</button>
      {value && <a href={withQuery(base, keep, hash)} className="text-sm font-semibold text-accent-text hover:underline">Clear</a>}
    </form>
  );
}

/** Previous / next links for a paged list, with "21–40 of 998". Hidden when everything fits on one page. */
export function Pager({ base, param, page, pages, total, size = 50, query, hash, testId }: { base: string; param: string; page: number; pages: number; total: number; size?: number; query: Query; hash?: string; testId?: string }) {
  if (pages <= 1) return total > 0 ? <p className="px-5 py-3 text-sm text-fg-3" data-testid={testId}>{total} in all</p> : null;
  const href = (p: number) => withQuery(base, { ...query, [param]: p > 1 ? String(p) : undefined }, hash);
  const from = (page - 1) * size + 1;
  const link = 'inline-flex min-h-11 items-center rounded-md border border-subtle px-3 font-semibold hover:bg-surface-2';
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm" data-testid={testId}>
      <span className="text-fg-3">{from}–{Math.min(from + size - 1, total)} of {total}</span>
      <span className="flex gap-2">
        {page > 1 ? <a className={link} href={href(page - 1)} rel="prev">← Previous</a> : <span className={`${link} opacity-40`} aria-disabled="true">← Previous</span>}
        <span className="inline-flex items-center px-2 text-fg-3">Page {page} of {pages}</span>
        {page < pages ? <a className={link} href={href(page + 1)} rel="next">Next →</a> : <span className={`${link} opacity-40`} aria-disabled="true">Next →</span>}
      </span>
    </nav>
  );
}

export const Page = ({ children }: { children: ReactNode }) => (
  <main id="main" className="mx-auto flex w-full max-w-[1100px] flex-col gap-5 px-[var(--gutter)] py-6">{children}</main>
);
