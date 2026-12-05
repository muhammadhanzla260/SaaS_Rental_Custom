import type { ReactNode } from 'react';
import { Card, cx } from '@/components/kit/core';

/** Numbered steps for work that has an order (pay owners, close a month). */
export function Steps({ children }: { children: ReactNode }) {
  return <Card className="p-0"><ol className="flex flex-col">{children}</ol></Card>;
}

export function Step({ n, title, text, children, done }: { n: number; title: string; text: string; children?: ReactNode; done?: boolean }) {
  return (
    <li className="flex flex-wrap items-center gap-4 border-t border-subtle px-5 py-4 first:border-0">
      <span aria-hidden="true" className={cx('grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold', done ? 'bg-success-bg text-success-fg' : 'bg-accent-soft text-accent-text')}>{done ? '✓' : n}</span>
      <div className="min-w-[220px] flex-1">
        <p className="font-semibold">{title}</p>
        <p className="text-sm text-fg-2">{text}</p>
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </li>
  );
}
