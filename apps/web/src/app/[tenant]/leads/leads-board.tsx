'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { GripVertical, Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState, useTransition } from 'react';
import { formatMoney, LEAD_STAGE_LABELS, LEAD_STAGES, leadMove, leadNote, type LeadStage } from '@rental/core';
import type { LeadCard, LeadsBoard as Board } from '@rental/db';
import { Button, cx, Input, LinkButton, Modal, Pill, Spinner, useToast } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import { transitionOrderAction } from '@/server/actions/commerce';

/** The coloured bar on top of each column. */
const BAR: Record<LeadStage, string> = {
  new: 'bg-info-fg',
  quote_sent: 'bg-warning',
  booked: 'bg-success',
  completed: 'bg-fg-3',
  rain_check: 'bg-accent',
  refunded: 'bg-danger',
  cancelled: 'bg-fg-3',
};

const ago = (iso: string) => {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days} d ago` : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};
/** In the workspace's time zone, so the server and the browser show the same day. */
const eventDay = (iso: string, tz: string) => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz });

function Card({ slug, card, today, currency, tz, canMove, onMove, onDragStart, onDragEnd }: {
  slug: string; card: LeadCard; today: string; currency: string; tz: string; canMove: boolean;
  onMove: (card: LeadCard, to: LeadStage) => void; onDragStart: (card: LeadCard) => void; onDragEnd: () => void;
}) {
  const note = leadNote(card.order, today);
  const href = card.order ? `/${slug}/orders/${card.order.id}` : `/${slug}/customers?id=${card.customerId}`;
  // Columns this card can be moved to (Quote sent is never offered: quotes are sent from the order page).
  const targets = canMove && card.order
    ? LEAD_STAGES.filter((s) => s !== card.stage && leadMove(card.stage, s, card.order).kind !== 'refuse')
    : [];
  return (
    <div
      draggable={canMove && !!card.order}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', card.customerId); onDragStart(card); }}
      onDragEnd={onDragEnd}
      className={cx('group rounded-xl border border-subtle bg-surface shadow-sm transition hover:border-strong', canMove && card.order && 'cursor-grab active:cursor-grabbing')}
      data-lead={card.customerId}
    >
      <Link href={href} draggable={false} className="block rounded-xl p-3 outline-none focus-visible:ring-2 focus-visible:ring-accent">
        <div className="flex items-start justify-between gap-2">
          <p className="flex min-w-0 items-center gap-1 truncate text-sm font-semibold text-fg">
            {canMove && card.order && <GripVertical className="size-3.5 shrink-0 text-fg-3 opacity-0 transition group-hover:opacity-100" aria-hidden />}
            <span className="truncate">{card.name}</span>
          </p>
          {card.order && <span className="mono shrink-0 text-[13px] font-semibold text-fg">{formatMoney(card.order.totalCents, card.order.currency ?? currency)}</span>}
        </div>
        {card.order ? (
          <p className="mt-0.5 truncate text-[13px] text-fg-2">
            <span className="mono">{card.order.number}</span> · {eventDay(card.order.eventStartsAt, tz)}{card.order.eventType ? ` · ${card.order.eventType}` : ''}
          </p>
        ) : (
          <p className="mt-0.5 truncate text-[13px] text-fg-2">{card.email ?? card.phone ?? 'No contact details'}{card.source ? ` · ${card.source}` : ''}</p>
        )}
        <div className="mt-2 flex items-center justify-between gap-2">
          {note ? <Pill tone={note.tone}>{note.text}</Pill> : <span className="text-[12px] text-fg-3">{card.order ? (card.order.status === 'draft' ? 'Draft' : '') : 'No order yet'}</span>}
          <span className="shrink-0 text-[12px] text-fg-3" suppressHydrationWarning>{ago(card.activityAt)}</span>
        </div>
      </Link>
      {targets.length > 0 && (
        <div className="border-t border-subtle px-3 py-1.5">
          {/* Touch and keyboard: the same moves as dragging. */}
          <select
            aria-label={`Move ${card.name} to`}
            value=""
            onChange={(e) => { const to = e.target.value as LeadStage; e.target.value = ''; if (to) onMove(card, to); }}
            className="w-full cursor-pointer bg-transparent text-[12px] font-semibold text-fg-2 outline-none focus-visible:text-fg"
          >
            <option value="">Move to…</option>
            {targets.map((s) => <option key={s} value={s}>{LEAD_STAGE_LABELS[s].label}</option>)}
          </select>
        </div>
      )}
    </div>
  );
}

export function LeadsBoard({ slug, board, q, currency, tz, canCreate }: { slug: string; board: Board; q: string; currency: string; tz: string; canCreate: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [search, setSearch] = useState(q);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragged = useRef<LeadCard | null>(null);
  const [over, setOver] = useState<LeadStage | null>(null);
  const [completing, setCompleting] = useState<LeadCard | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (search === q) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const s = search.trim();
      start(() => router.replace(s ? `${pathname}?q=${encodeURIComponent(s)}` : pathname, { scroll: false }));
    }, 250);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A drop or a "Move to" pick: do the real step on the order. */
  function move(card: LeadCard, to: LeadStage) {
    const m = leadMove(card.stage, to, card.order);
    if (m.kind === 'none') return;
    if (m.kind === 'refuse') { toast(m.message, 'error'); return; }
    if (m.kind === 'complete') { setCompleting(card); return; }
    router.push(`/${slug}/orders/${card.order!.id}?do=${m.do}`);
  }

  async function complete() {
    if (!completing?.order) return;
    setBusy(true);
    const r = await transitionOrderAction(slug, completing.order.id, 'complete');
    setBusy(false);
    if (!r.ok) { toast(r.error, 'error'); return; }
    toast(`${completing.order.number} is completed.`, 'ok');
    setCompleting(null);
    router.refresh();
  }

  const total = LEAD_STAGES.reduce((n, s) => n + board.columns[s].total, 0);
  return (
    <>
      <Topbar
        crumbs={[{ label: 'Leads' }]}
        actions={canCreate && <LinkButton href={`/${slug}/orders/new`} size="sm" icon={<Plus className="size-4" />}>New order</LinkButton>}
      />
      <PageBody wide>
        <h1 className="mb-2 font-display text-[32px] font-extrabold tracking-tight text-fg sm:text-4xl">Leads</h1>
        <p className="mb-5 max-w-2xl text-sm text-fg-2">
          Every customer moves by themselves as their latest order moves: new, quote sent, booked, completed, or cancelled with a rain check or refund.
          {canCreate && ' Drag a card (or use Move to) to book, complete or cancel its order.'}
        </p>
        <div className="relative mb-5 max-w-md">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-3" aria-hidden />
          <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, email, phone or order number" aria-label="Search leads" className="ps-9" />
          {pending && <Spinner className="absolute end-3 top-1/2 size-4 -translate-y-1/2 text-fg-2" />}
        </div>

        {total === 0 ? (
          <p className="rounded-xl border border-dashed border-subtle p-8 text-center text-sm text-fg-2">
            {q ? 'No customers match this search.' : 'No customers yet. New customers and quotes show up here by themselves.'}
          </p>
        ) : (
          <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-4 sm:-mx-0 sm:px-0" role="list" aria-label="Leads board">
            {LEAD_STAGES.map((stage) => {
              const col = board.columns[stage];
              return (
                <section
                  key={stage}
                  role="listitem"
                  aria-label={`${LEAD_STAGE_LABELS[stage].label}: ${col.total}`}
                  data-stage={stage}
                  onDragOver={(e) => { if (!dragged.current) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== stage) setOver(stage); }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === stage ? null : o)); }}
                  onDrop={(e) => { e.preventDefault(); setOver(null); const c = dragged.current; dragged.current = null; if (c) move(c, stage); }}
                  className={cx('flex w-[82vw] max-w-[300px] shrink-0 snap-start flex-col rounded-2xl bg-sunken transition sm:w-[280px]', over === stage && 'ring-2 ring-accent')}
                >
                  <div className={cx('h-1 rounded-t-2xl', BAR[stage])} />
                  <header className="flex items-baseline justify-between gap-2 px-3 pb-2 pt-3">
                    <h2 className="text-sm font-bold text-fg">{LEAD_STAGE_LABELS[stage].label}</h2>
                    <span className="mono text-[13px] font-semibold text-fg-2">{col.total}</span>
                  </header>
                  <p className="px-3 pb-2 text-[12px] text-fg-3">{LEAD_STAGE_LABELS[stage].hint}</p>
                  <div className="flex flex-1 flex-col gap-2 px-2 pb-2">
                    {col.cards.map((card) => (
                      <Card key={card.customerId} slug={slug} card={card} today={board.today} currency={currency} tz={tz} canMove={canCreate}
                        onMove={move} onDragStart={(c) => { dragged.current = c; }} onDragEnd={() => { dragged.current = null; setOver(null); }} />
                    ))}
                    {col.cards.length === 0 && <p className="px-2 py-6 text-center text-[13px] text-fg-3">Nobody here</p>}
                    {col.total > col.cards.length && <p className="px-2 py-2 text-center text-[12px] text-fg-3">Showing the {col.cards.length} most recent. Search to find others.</p>}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </PageBody>

      <Modal
        open={!!completing}
        onClose={() => setCompleting(null)}
        title={`Complete ${completing?.order?.number ?? ''}?`}
        sub={`Marks ${completing?.name ?? 'this'} event as done. Use this once the event has happened.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCompleting(null)}>Not yet</Button>
            <Button pending={busy} onClick={complete}>Mark completed</Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">The card moves to Completed. Payments and the invoice stay as they are.</p>
      </Modal>
    </>
  );
}
