import type { ComponentProps, ReactNode } from 'react';
import { format, fromCents, money, toMajorString } from '@rental/kernel';
import { Field, Input, Select } from '@/components/kit/forms';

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

export function Choose({ label, name, id, defaultValue, children }: { label: string; name: string; id?: string; defaultValue?: string; children: ReactNode }) {
  return (
    <Field label={label} htmlFor={id ?? name} className="w-44 [.stack_&]:w-full">
      <Select id={id ?? name} name={name} defaultValue={defaultValue}>{children}</Select>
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

export const Page = ({ children }: { children: ReactNode }) => (
  <main id="main" className="mx-auto flex w-full max-w-[1100px] flex-col gap-5 px-[var(--gutter)] py-6">{children}</main>
);
