'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, Card, cx, LinkButton, Progress } from '@/components/kit/core';
import { Modal } from '@/components/kit/overlays';

export type Step = { title: string; why: string; action: string; href: string; done: boolean };

const TOUR = [
  { title: 'Welcome to property management', text: 'You collect rent that belongs to owners, keep your fee, and pay them the rest. These screens keep track of whose money is whose. Rent Hatch never holds money itself: it stays in your own bank accounts.' },
  { title: '1. Properties', text: 'Add each home with its owner, your fee and the repair reserve you keep back. Then add the tenant and the monthly rent.' },
  { title: '2. Rent', text: 'Bill what the tenant owes, then record what they pay. A check stays "Clearing" until you mark it cleared. Money that has not cleared cannot be paid out.' },
  { title: '3. Owner payouts', text: 'Move your fee to your operating account, then prepare the payout. A second person approves it. You send the money at your bank.' },
  { title: '4. Month end', text: 'Compare the trust account with your bank statement. A second person approves it, then you issue owner statements.' },
  { title: 'You are ready', text: 'The "Next step" panel at the top of every screen shows what to do now. You can replay this tour from there.' },
];

/** What to do next, on every property screen, plus a short tour on the first visit. */
export function Guide({ steps, userId }: { steps: Step[]; userId: string }) {
  const key = `rh-property-tour:${userId}`;
  const [slide, setSlide] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    try {
      // Not on top of a side panel the person just asked for.
      if (!localStorage.getItem(key) && !location.search.includes('new=')) setSlide(0);
    } catch {
      // Storage switched off: no automatic tour, the button still works.
    }
  }, [key]);
  const closeTour = () => {
    setSlide(null);
    try { localStorage.setItem(key, 'seen'); } catch {}
  };
  const done = steps.filter((s) => s.done).length;
  const next = steps.findIndex((s) => !s.done);
  const current = steps[next];

  return (
    <div className="mx-auto w-full max-w-[1100px] px-[var(--gutter)] pt-5">
      {!current ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-fg-2" data-testid="guide">
          <span aria-hidden="true" className="grid size-5 place-items-center rounded-full bg-success-bg text-[11px] font-bold text-success-fg">✓</span>
          Setup complete. Each month: bill rent, record payments, pay owners, then close the month.
          <Button variant="ghost" size="sm" onClick={() => setSlide(0)}>Take the tour</Button>
        </p>
      ) : (
      <Card className="border-accent/40 p-4" data-testid="guide">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-semibold uppercase tracking-wide text-accent-text">
              {current ? `Next step · ${next + 1} of ${steps.length}` : 'All set up'}
            </p>
            <p className="text-base font-bold">{current ? current.title : 'You have been through the whole monthly cycle.'}</p>
            <p className="text-sm text-fg-2">{current ? current.why : 'Each month: bill rent, record payments, pay owners, then close the month.'}</p>
          </div>
          {current && <LinkButton href={current.href}>{current.action}</LinkButton>}
        </div>
        <Progress className="mt-3" value={Math.round((done / steps.length) * 100)} label={`${done} of ${steps.length} steps done`} />
        <div className="mt-2 flex gap-2">
          <Button variant="ghost" size="sm" onClick={() => setAll(!all)} aria-expanded={all}>{all ? 'Hide steps' : 'See all steps'}</Button>
          <Button variant="ghost" size="sm" onClick={() => setSlide(0)}>Take the tour</Button>
        </div>
        {all && (
          <ol className="mt-2 flex flex-col gap-1 border-t border-subtle pt-3">
            {steps.map((s, i) => (
              <li key={s.title} className="flex items-center gap-3 text-sm">
                <span aria-hidden="true" className={cx('grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold', s.done ? 'bg-success-bg text-success-fg' : 'bg-sunken text-fg-2')}>{s.done ? '✓' : i + 1}</span>
                <Link href={s.href} className={cx('hover:underline', s.done && 'text-fg-3')}>{s.title}<span className="sr-only">{s.done ? ' (done)' : ''}</span></Link>
              </li>
            ))}
          </ol>
        )}
      </Card>
      )}

      <Modal
        open={slide !== null}
        onClose={closeTour}
        title={TOUR[slide ?? 0]!.title}
        sub={`${(slide ?? 0) + 1} of ${TOUR.length}`}
        footer={
          <div className="flex w-full justify-between gap-2" data-testid="tour-buttons">
            <Button variant="ghost" onClick={closeTour}>Skip tour</Button>
            <div className="flex gap-2">
              {!!slide && <Button variant="secondary" onClick={() => setSlide(slide - 1)}>Back</Button>}
              <Button onClick={() => (slide === TOUR.length - 1 ? closeTour() : setSlide((slide ?? 0) + 1))}>{slide === TOUR.length - 1 ? 'Start' : 'Next'}</Button>
            </div>
          </div>
        }
      >
        <p className="text-sm leading-relaxed text-fg-2">{TOUR[slide ?? 0]!.text}</p>
      </Modal>
    </div>
  );
}
