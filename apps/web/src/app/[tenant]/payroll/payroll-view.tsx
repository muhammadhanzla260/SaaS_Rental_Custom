'use client';

import { ChevronDown, ChevronLeft, ChevronRight, Download, History, Lock, MapPin, Pencil, Plus, Smartphone, Trash2, Unlock } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition, type ReactNode } from 'react';
import {
  AUTO_CLOCK_IN, decimalHours, formatMinutes, formatMoney, PAY_PERIOD_LABELS, PAY_PERIODS, PAY_TYPE_LABELS, PAY_TYPES, ROUNDING_STEPS, utcToWallTime, wallTimeToUtc,
  WEEK_DAYS, type PayrollSettings, type PayType,
} from '@rental/core';
import type { PayrollOverview } from '@rental/db';
import { Avatar, Button, Card, cx, EmptyState, Field, Input, Kpi, Modal, Notice, Pill, Select, Tabs, Textarea, Toggle, useToast } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import type { PayRateHistory, PeriodApprovals } from '@rental/db';
import {
  addShiftAction, approvePeriodAction, deletePayRateAction, deleteShiftAction, editShiftAction, payRateHistoryAction, periodApprovalsAction, reopenPeriodAction,
  reviewShortDayAction, revokeDeviceAction, savePayrollSettingsAction, setPayRateAction, shiftHistoryAction, shortDayHistoryAction, type ShiftHistory, type ShortDayHistory,
} from '@/server/actions/payroll';

type Jsonify<T> = T extends Date ? string : T extends (infer U)[] ? Jsonify<U>[] : T extends object ? { [K in keyof T]: Jsonify<T[K]> } : T;
type Data = Jsonify<PayrollOverview>;
type Person = Data['people'][number];
type Shift = Data['shifts'][number];
type Loc = { id: string; name: string; timezone: string };
type Tab = 'timesheets' | 'rates' | 'settings';

const FLAG: Record<string, { label: string; tone: 'warning' | 'info' | 'neutral' | 'danger' }> = {
  unscheduled: { label: 'No event that day', tone: 'neutral' },
  clock_out_away: { label: 'Clocked out away', tone: 'warning' },
  auto_closed: { label: 'Clock-out missed', tone: 'danger' },
  edited: { label: 'Edited', tone: 'info' },
  added_by_manager: { label: 'Added by manager', tone: 'info' },
  weak_gps: { label: 'Weak GPS', tone: 'warning' },
  no_gps: { label: 'No GPS (zone signal only)', tone: 'warning' },
  late_signal: { label: 'Phone sent it late', tone: 'neutral' },
  closed_payroll_off: { label: 'Closed: payroll turned off', tone: 'warning' },
};
const SOURCE: Record<string, string> = { geofence: 'Warehouse zone', switch: 'Clock button', manager: 'Manager', auto_limit: 'Shift limit' };

const time = (d: string, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(d));
const day = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
const when = (d: string, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(d));
const money = (c: number, cur: string) => formatMoney(c, cur);

function useAct() {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const act = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>, done?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) { toast(r.message ?? 'Saved.', 'ok'); done?.(); router.refresh(); }
      else toast(r.error ?? 'Something went wrong.', 'error');
    });
  return { act, pending };
}

export function PayrollView({ slug, tz, readOnly, tab: initial, data, locations }: { slug: string; tz: string; readOnly: boolean; tab: Tab; data: Data; locations: Loc[] }) {
  const [tab, setTab] = useState<Tab>(initial);
  const base = `/${slug}/payroll`;
  return (
    <>
      <Topbar crumbs={[{ label: 'Payroll' }]} />
      <PageBody>
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-fg">Payroll</h1>
            <p className="mt-1 text-[15px] text-fg-2">Coach and crew hours from the warehouse clock, their pay, and the pay periods you approve and export.</p>
          </div>
        </div>
        {!data.settings.enabled && tab !== 'settings' && <SetupCard slug={slug} data={data} go={(t) => { setTab(t); window.history.replaceState(null, '', `${base}?tab=${t}`); }} />}
        {data.locationsWithoutPin.length > 0 && (
          <Notice kind="warning" className="mb-5">
            {data.locationsWithoutPin.join(', ')} {data.locationsWithoutPin.length === 1 ? 'has' : 'have'} no map pin, so coaches can’t clock in there. Add the address in <Link className="font-semibold underline" href={`/${slug}/settings/locations`}>Locations</Link>.
          </Notice>
        )}
        <Tabs<Tab>
          label="Payroll"
          value={tab}
          onSelect={(t) => { setTab(t); window.history.replaceState(null, '', t === 'timesheets' ? base : `${base}?tab=${t}`); }}
          tabs={[{ value: 'timesheets', label: 'Timesheets' }, { value: 'rates', label: 'Pay rates' }, { value: 'settings', label: 'Settings' }]}
          className="mb-6"
        />
        {tab === 'timesheets' && (data.settings.enabled || data.shifts.length > 0) && <Timesheets slug={slug} tz={tz} readOnly={readOnly} data={data} locations={locations} />}
        {tab === 'rates' && <Rates slug={slug} readOnly={readOnly} data={data} />}
        {tab === 'settings' && <SettingsForm slug={slug} readOnly={readOnly} initial={data.settings as PayrollSettings} />}
      </PageBody>
    </>
  );
}

/** Payroll is off: three steps instead of a dashboard of zeros. */
function SetupCard({ slug, data, go }: { slug: string; data: Data; go: (t: Tab) => void }) {
  const people = data.people.filter((x) => x.current);
  const withPay = people.filter((x) => x.rates.length > 0).length;
  const pins = data.locationsWithoutPin.length === 0 && data.warehouses.length > 0;
  const steps: { done: boolean; title: string; body: ReactNode; action: ReactNode }[] = [
    { done: false, title: 'Choose your pay rules and turn payroll on', body: 'Pay period, overtime, and whether coaches see their estimated pay. Nobody is clocked in until you turn it on.', action: <Button onClick={() => go('settings')}>Open settings</Button> },
    { done: people.length > 0 && withPay === people.length, title: 'Set each person’s pay', body: people.length ? `${withPay} of ${people.length} coaches and crew have pay set.` : 'Invite coaches and crew in Team & roles first.', action: <Button variant="secondary" onClick={() => go('rates')}>Pay rates</Button> },
    { done: pins, title: 'Check each warehouse has a map pin', body: pins ? `Clock-in zones: ${data.warehouses.map((w) => `${w.name} (${w.radiusM} m)`).join(', ')}.` : 'Coaches can only clock in at a location with an address on the map.', action: <Link className="press inline-flex h-11 items-center rounded-[var(--radius-control)] border border-control bg-surface px-4 text-[14px] font-semibold text-fg hover:bg-hover" href={`/${slug}/settings/locations`}>Locations</Link> },
  ];
  return (
    <Card className="mb-6 p-5">
      <h2 className="font-display text-lg font-bold text-fg">Set up payroll</h2>
      <p className="mt-1 text-[14px] text-fg-2">Payroll is off, so nobody is clocked in yet.</p>
      <ol className="mt-4 flex flex-col gap-4">
        {steps.map((st, i) => (
          <li key={st.title} className="flex flex-wrap items-start gap-3">
            <span className={cx('grid size-8 shrink-0 place-items-center rounded-full text-[14px] font-bold', st.done ? 'bg-success text-white dark:text-night' : 'bg-sunken text-fg')} aria-hidden="true">{st.done ? '✓' : i + 1}</span>
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-semibold text-fg">{st.title}{st.done && <span className="sr-only"> (done)</span>}</p>
              <p className="text-[14px] text-fg-2">{st.body}</p>
            </div>
            {st.action}
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** Yes / no before an action that cannot be undone from here. */
function ConfirmModal({ title, sub, action, danger, onClose, onConfirm }: { title: string; sub: string; action: string; danger?: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal open onClose={onClose} title={title} sub={sub} width={440}
      footer={<div className="flex w-full justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} onClick={() => { onConfirm(); onClose(); }}>{action}</Button></div>}>
      <span className="sr-only">{sub}</span>
    </Modal>
  );
}

/** A POSTed form, so a link or a prefetch can never mark a period exported. */
function ExportButton({ action, period, kind, label }: { action: string; period: { start: string; end: string }; kind: 'summary' | 'shifts'; label: string }) {
  return (
    <form method="post" action={action}>
      <input type="hidden" name="start" value={period.start} />
      <input type="hidden" name="end" value={period.end} />
      <input type="hidden" name="kind" value={kind} />
      <button type="submit" className="press inline-flex h-11 items-center gap-2 rounded-[var(--radius-control)] border border-control bg-surface px-4 text-[14px] font-semibold text-fg hover:bg-hover">
        <Download className="size-4" aria-hidden="true" /> {label}
      </button>
    </form>
  );
}

// --- timesheets ---------------------------------------------------------------------------------

function Timesheets({ slug, tz, readOnly, data, locations }: { slug: string; tz: string; readOnly: boolean; data: Data; locations: Loc[] }) {
  const { act, pending } = useAct();
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ person: Person; shift: Shift | null } | null>(null);
  const [history, setHistory] = useState<Shift | null>(null);
  const [reopen, setReopen] = useState(false);
  const [approvals, setApprovals] = useState(false);
  const [unpair, setUnpair] = useState<Person | null>(null);
  const [review, setReview] = useState<{ person: Person; date: string; minutes: number; rateCents: number; decision: 'pay' | 'no_pay' } | null>(null);
  const [dayLog, setDayLog] = useState<{ person: Person; date: string } | null>(null);
  const p = data.period;
  const ended = p.end < data.today;
  const base = `/${slug}/payroll`;
  const qs = (o: number) => (o === 0 ? base : `${base}?p=${o}`);
  const canExport = !data.settings.requireApproval || !!p.approved;
  const people = data.people.filter((x) => x.current || x.shiftCount > 0);
  const onClock = data.people.filter((x) => x.open);

  return (
    <div className="flex flex-col gap-5">
      <Card className="flex flex-wrap items-center gap-3 p-4">
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
          <Link href={qs(p.offset - 1)} className="press grid size-11 shrink-0 place-items-center rounded-full bg-sunken" aria-label="Previous pay period"><ChevronLeft className="size-5" /></Link>
          <div className="min-w-0 flex-1 text-center sm:text-start">
            <p className="text-[12px] font-semibold uppercase tracking-wide text-fg-2">{p.offset === 0 ? 'Current pay period' : 'Pay period'} · {PAY_PERIOD_LABELS[data.settings.period].toLowerCase()}</p>
            <p className="font-display text-lg font-bold text-fg">{day(p.start)} – {day(p.end)}</p>
          </div>
          <Link href={qs(p.offset + 1)} className="press grid size-11 shrink-0 place-items-center rounded-full bg-sunken" aria-label="Next pay period"><ChevronRight className="size-5" /></Link>
        </div>
        <span className="ms-1">
          {p.approved ? <Pill tone="success">Approved {when(p.approved.at, tz)}{p.approved.exportedAt ? ' · exported' : ''}</Pill> : ended ? <Pill tone="warning">Waiting for approval</Pill> : <Pill tone="info">In progress</Pill>}
        </span>
        <div className="ms-auto flex flex-wrap gap-2">
          {p.approved ? (
            <Button variant="secondary" icon={<Unlock className="size-4" />} disabled={readOnly} onClick={() => setReopen(true)}>Reopen</Button>
          ) : (
            <Button
              icon={<Lock className="size-4" />}
              disabled={readOnly || !ended || data.openInPeriod > 0 || data.shortDaysPending > 0}
              pending={pending}
              title={!ended ? 'You can approve once the period has ended.' : data.openInPeriod ? 'Someone is still clocked in.' : data.shortDaysPending ? 'Decide on the short days first.' : undefined}
              onClick={() => act(() => approvePeriodAction(slug, { start: p.start, end: p.end }))}
            >
              Approve period
            </Button>
          )}
          {p.approvals > 0 && <Button variant="ghost" icon={<History className="size-4" />} onClick={() => setApprovals(true)}>Approval history</Button>}
          {canExport ? (
            <>
              <ExportButton action={`${base}/export`} period={p} kind="summary" label="Pay summary CSV" />
              <ExportButton action={`${base}/export`} period={p} kind="shifts" label="Shifts CSV" />
            </>
          ) : (
            <span className="self-center text-[13px] text-fg-2">Export opens once the period is approved.</span>
          )}
        </div>
      </Card>

      {data.shortDaysPending > 0 && (
        <Notice kind="warning">
          {data.shortDaysPending} short day-rate day{data.shortDaysPending === 1 ? '' : 's'} {data.shortDaysPending === 1 ? 'is' : 'are'} waiting for your decision (under {data.settings.dayRateMinHours} hours). Open the person below to pay the day or not, with a note. The period can be approved after that.
        </Notice>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 [&_.tnum]:max-sm:text-[24px] [&_.tnum]:whitespace-nowrap">
        <Kpi label="Hours" value={formatMinutes(data.totals.minutes)} />
        <Kpi label="Overtime" value={formatMinutes(data.totals.overtimeMinutes)} tone={data.totals.overtimeMinutes ? 'warning' : undefined} />
        <Kpi label="Pay this period" value={money(data.totals.cents, data.currency)} />
        <Kpi label="On the clock now" value={String(onClock.length)} tone={onClock.length ? 'success' : undefined} />
      </div>

      {onClock.length > 0 && (
        <Card className="p-4">
          <h2 className="mb-2 font-display text-[15px] font-bold text-fg">On the clock now</h2>
          <ul className="flex flex-wrap gap-2">
            {onClock.map((x) => (
              <li key={x.userId} className="flex items-center gap-2 rounded-full bg-success-bg py-1 pe-3 ps-1 text-[13px] text-success-fg">
                <Avatar name={x.name} src={x.image} size={24} />
                <span className="font-semibold">{x.name}</span> since {time(x.open!.startedAt, tz)}{x.open!.locationName ? ` · ${x.open!.locationName}` : ''}{x.open!.returnedAt ? ' · back' : ''}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {people.length === 0 ? (
        <EmptyState title="No coaches or crew yet" sub="Invite them in Team & roles with the Coach or Crew role. Their hours show up here." />
      ) : (
        <Card className="overflow-hidden">
          <div className="hidden grid-cols-[minmax(0,2.2fr)_repeat(4,minmax(0,1fr))_40px] gap-3 border-b border-subtle bg-sunken px-4 py-2 text-[12px] font-semibold uppercase tracking-wide text-fg-2 md:grid">
            <span>Person</span><span className="text-right">Hours</span><span className="text-right">Overtime</span><span>Rate</span><span className="text-right">Pay</span><span />
          </div>
          <ul className="divide-y divide-subtle">
            {people.map((x) => {
              const mine = data.shifts.filter((s) => s.userId === x.userId);
              const isOpen = open === x.userId;
              return (
                <li key={x.userId}>
                  <button type="button" className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left hover:bg-hover md:grid-cols-[minmax(0,2.2fr)_repeat(4,minmax(0,1fr))_40px]" onClick={() => setOpen(isOpen ? null : x.userId)} aria-expanded={isOpen}>
                    <span className="flex min-w-0 items-center gap-3">
                      <Avatar name={x.name} src={x.image} size={34} />
                      <span className="min-w-0">
                        <span className="block truncate text-[14px] font-semibold text-fg">{x.name}</span>
                        <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-fg-2">
                          <span className="capitalize">{x.role}</span>
                          {x.device ? <span className="inline-flex items-center gap-1"><Smartphone className="size-3" />{x.device.permission === 'always' ? 'auto clock-in on' : 'app, location not “Always”'}</span> : <span>Phone app not set up</span>}
                          {x.flagged > 0 && <Pill tone="warning" dot={false}>{x.flagged} to check</Pill>}
                          {x.pay?.missingRate && <Pill tone="danger" dot={false}>No pay rate</Pill>}
                          {(x.pay?.shortDays ?? []).some((d) => d.decision === 'pending') && <Pill tone="warning" dot={false}>Short day to decide</Pill>}
                        </span>
                      </span>
                    </span>
                    <span className="mono text-right text-[14px] font-semibold text-fg md:order-none">{formatMinutes(x.pay?.minutes ?? 0)}<span className="block text-[12px] font-normal text-fg-2 md:hidden">{money(x.pay?.totalCents ?? 0, data.currency)}</span></span>
                    <span className="mono hidden text-right text-[14px] text-fg md:block">{formatMinutes(x.pay?.overtimeMinutes ?? 0)}</span>
                    <span className="hidden text-[13px] text-fg-2 md:block">{x.pay?.payType && x.pay.rateCents != null ? `${money(x.pay.rateCents, data.currency)} ${PAY_TYPE_LABELS[x.pay.payType as PayType].unit}` : x.rates[0] ? `${money(x.rates[0].rateCents, data.currency)} ${PAY_TYPE_LABELS[x.rates[0].payType as PayType].unit}` : '—'}</span>
                    <span className="mono hidden text-right text-[14px] font-bold text-fg md:block">{money(x.pay?.totalCents ?? 0, data.currency)}</span>
                    <ChevronDown className={cx('hidden size-4 text-fg-2 transition-transform md:block', isOpen && 'rotate-180')} />
                  </button>
                  {isOpen && (
                    <div className="border-t border-subtle bg-canvas px-4 py-3">
                      {mine.length ? (
                        <ul className="flex flex-col gap-2">
                          {mine.map((s) => {
                            const ps = x.pay?.shifts.find((q) => q.id === s.id);
                            const shiftTz = locations.find((l) => l.id === s.locationId)?.timezone ?? tz;
                            return (
                              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-control)] bg-surface p-3">
                                <span className="w-28 text-[13px] font-semibold text-fg">{day(s.workDate)}</span>
                                <span className="mono text-[13px] text-fg">{time(s.startedAt, shiftTz)} – {s.endedAt ? time(s.endedAt, shiftTz) : 'now'}</span>
                                <span className="mono text-[13px] font-semibold text-fg">{formatMinutes(ps?.minutes ?? 0)}</span>
                                {(ps?.overtimeMinutes ?? 0) > 0 && <Pill tone="violet" dot={false}>{formatMinutes(ps!.overtimeMinutes)} OT</Pill>}
                                <span className="text-[12px] text-fg-2"><MapPin className="me-0.5 inline size-3" />{s.locationName ?? '—'} · in by {SOURCE[s.startSource]}{s.endSource ? `, out by ${SOURCE[s.endSource]}` : ''}</span>
                                {s.flags.map((f) => FLAG[f] && <Pill key={f} tone={FLAG[f]!.tone} dot={false}>{FLAG[f]!.label}</Pill>)}
                                {s.status === 'approved' && <Pill tone="success" dot={false}>Approved</Pill>}
                                <span className="ms-auto flex gap-1">
                                  <Button variant="ghost" icon={<History className="size-4" />} onClick={() => setHistory(s)}>History</Button>
                                  {s.status !== 'approved' && <Button variant="ghost" icon={<Pencil className="size-4" />} disabled={readOnly} onClick={() => setEdit({ person: x, shift: s })}>Fix</Button>}
                                </span>
                                {s.note && <p className="w-full text-[12px] text-fg-2">Note: {s.note}</p>}
                              </li>
                            );
                          })}
                        </ul>
                      ) : <p className="text-[13px] text-fg-2">No shifts in this period.</p>}
                      {(x.pay?.shortDays ?? []).length > 0 && (
                        <div className="mt-3 rounded-[var(--radius-control)] border border-warning/40 bg-surface p-3">
                          <h3 className="text-[14px] font-semibold text-fg">Short days on the day rate</h3>
                          <p className="text-[13px] text-fg-2">Days under {data.settings.dayRateMinHours} hours are paid only when you approve them, with a note.</p>
                          <ul className="mt-2 flex flex-col gap-2">
                            {x.pay!.shortDays.map((d) => {
                              const r = data.dayReviews.find((q) => q.userId === x.userId && q.date === d.date);
                              return (
                                <li key={d.date} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                  <span className="w-28 text-[14px] font-semibold text-fg">{day(d.date)}</span>
                                  <span className="mono text-[14px] text-fg">{formatMinutes(d.minutes)} worked</span>
                                  <span className="text-[14px] text-fg-2">day rate {money(d.rateCents, data.currency)}</span>
                                  {d.decision === 'pending' ? <Pill tone="warning" dot={false}>Waiting for you</Pill> : d.decision === 'pay' ? <Pill tone="success" dot={false}>Paid</Pill> : <Pill tone="neutral" dot={false}>Not paid</Pill>}
                                  {r && <span className="w-full text-[13px] text-fg-2">“{r.note}”{r.decidedBy ? ` · ${r.decidedBy}` : ''}, {when(r.decidedAt, tz)}</span>}
                                  <span className="ms-auto flex flex-wrap gap-1">
                                    {r && <Button variant="ghost" icon={<History className="size-4" />} onClick={() => setDayLog({ person: x, date: d.date })}>History</Button>}
                                    {!p.approved && d.decision !== 'pay' && <Button variant="secondary" disabled={readOnly} onClick={() => setReview({ person: x, date: d.date, minutes: d.minutes, rateCents: d.rateCents, decision: 'pay' })}>Pay the day</Button>}
                                    {!p.approved && d.decision !== 'no_pay' && <Button variant="ghost" disabled={readOnly} onClick={() => setReview({ person: x, date: d.date, minutes: d.minutes, rateCents: d.rateCents, decision: 'no_pay' })}>Don’t pay</Button>}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {!p.approved && <Button variant="secondary" icon={<Plus className="size-4" />} disabled={readOnly} onClick={() => setEdit({ person: x, shift: null })}>Add a shift</Button>}
                        {x.pay && (x.pay.events > 0 || x.pay.otherCents > 0) && <span className="text-[12px] text-fg-2">{x.pay.events} event{x.pay.events === 1 ? '' : 's'} · {x.pay.days} day{x.pay.days === 1 ? '' : 's'}</span>}
                        {x.device && <Button variant="ghost" disabled={readOnly} onClick={() => setUnpair(x)}>Remove their phone</Button>}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {edit && <ShiftModal slug={slug} tz={tz} person={edit.person} shift={edit.shift} locations={locations} onClose={() => setEdit(null)} />}
      {history && <HistoryModal slug={slug} tz={tz} shift={history} onClose={() => setHistory(null)} />}
      {review && (
        <ReasonModal
          title={review.decision === 'pay' ? `Pay ${review.person.name} the full day?` : `Don’t pay ${review.person.name} for this day?`}
          sub={`${day(review.date)}: ${formatMinutes(review.minutes)} worked, day rate ${money(review.rateCents, data.currency)}. Your note is kept with the decision.`}
          label="Note" action={review.decision === 'pay' ? 'Approve and pay' : 'Don’t pay'} danger={review.decision === 'no_pay'}
          onClose={() => setReview(null)}
          onConfirm={(note, done) => act(() => reviewShortDayAction(slug, { userId: review.person.userId, date: review.date, decision: review.decision, note }), done)}
        />
      )}
      {dayLog && <ShortDayHistoryModal slug={slug} tz={tz} person={dayLog.person} date={dayLog.date} onClose={() => setDayLog(null)} />}
      {approvals && <ApprovalsModal slug={slug} tz={tz} period={p} currency={data.currency} onClose={() => setApprovals(false)} />}
      {unpair?.device && <ConfirmModal title={`Remove ${unpair.name}’s phone?`} sub="Automatic clock-in stops on it. They can pair it again by signing in to the app." action="Remove phone" danger onClose={() => setUnpair(null)} onConfirm={() => act(() => revokeDeviceAction(slug, unpair.device!.id))} />}
      {reopen && <ReasonModal title="Reopen this pay period?" sub="Its shifts unlock so you can fix them. If you already paid from the export, export again after." action="Reopen" onClose={() => setReopen(false)} onConfirm={(reason, done) => act(() => reopenPeriodAction(slug, { start: p.start, end: p.end }, reason), done)} />}
    </div>
  );
}

function ShiftModal({ slug, tz, person, shift, locations, onClose }: { slug: string; tz: string; person: Person; shift: Shift | null; locations: Loc[]; onClose: () => void }) {
  const { act, pending } = useAct();
  const locTz = (id: string | null) => locations.find((l) => l.id === id)?.timezone ?? tz;
  const startTz = locTz(shift?.locationId ?? locations[0]?.id ?? null);
  const s0 = shift ? utcToWallTime(new Date(shift.startedAt), startTz) : { date: utcToWallTime(new Date(), startTz).date, time: '08:00' };
  const e0 = shift?.endedAt ? utcToWallTime(new Date(shift.endedAt), startTz) : null;
  const [v, setV] = useState({
    date: s0.date, start: s0.time.slice(0, 5), endDate: e0?.date ?? s0.date, end: e0?.time.slice(0, 5) ?? (shift ? '' : '17:00'),
    locationId: shift?.locationId ?? locations[0]?.id ?? '', note: shift?.note ?? '', reason: '',
  });
  const [del, setDel] = useState(false);
  const zone = locTz(v.locationId || null);
  const save = () => {
    const startedAt = wallTimeToUtc(v.date, v.start, zone).toISOString();
    const endedAt = v.end ? wallTimeToUtc(v.endDate, v.end, zone).toISOString() : null;
    const body = { startedAt, endedAt, locationId: v.locationId || null, note: v.note || null, reason: v.reason };
    act(() => (shift ? editShiftAction(slug, shift.id, body) : addShiftAction(slug, person.userId, body)), onClose);
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={shift ? `Fix ${person.name}’s shift` : `Add a shift for ${person.name}`}
      sub="Times are at the warehouse. The reason is saved in the shift’s history."
      footer={
        <div className="flex w-full items-center gap-2">
          {shift && <Button variant="danger-ghost" icon={<Trash2 className="size-4" />} onClick={() => setDel(true)}>Delete</Button>}
          <Button variant="secondary" className="ms-auto" onClick={onClose}>Cancel</Button>
          <Button pending={pending} disabled={!v.reason.trim() || !v.start || (!shift && !v.end)} onClick={save}>{shift ? 'Save' : 'Add shift'}</Button>
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="Started" htmlFor="sh-date"><Input id="sh-date" type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value, endDate: v.endDate < e.target.value ? e.target.value : v.endDate })} /></Field>
        <Field label="at" htmlFor="sh-start"><Input id="sh-start" type="time" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} /></Field>
        <Field label="Ended" htmlFor="sh-edate" hint={shift && !shift.endedAt ? 'Leave the time empty to keep them on the clock.' : undefined}><Input id="sh-edate" type="date" value={v.endDate} onChange={(e) => setV({ ...v, endDate: e.target.value })} /></Field>
        <Field label="at" htmlFor="sh-end"><Input id="sh-end" type="time" value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} /></Field>
        <Field label="Warehouse" htmlFor="sh-loc" className="col-span-2">
          <Select id="sh-loc" value={v.locationId} onChange={(e) => setV({ ...v, locationId: e.target.value })}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <Field label="Note for the coach" htmlFor="sh-note" optional className="col-span-2"><Input id="sh-note" value={v.note} maxLength={500} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
        <Field label="Why" htmlFor="sh-reason" className="col-span-2" hint="For example: “Forgot to clock out, finished at 6:15 per text.”"><Textarea id="sh-reason" rows={2} value={v.reason} maxLength={500} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
      </div>
      {del && shift && (
        <ReasonModal title="Delete this shift?" sub="The hours come off this pay period. The history keeps what was deleted and why." action="Delete shift" danger onClose={() => setDel(false)} onConfirm={(reason, done) => act(() => deleteShiftAction(slug, shift.id, reason), () => { done(); onClose(); })} />
      )}
    </Modal>
  );
}

function ReasonModal({ title, sub, action, danger, label = 'Why', onClose, onConfirm }: { title: string; sub: string; action: string; danger?: boolean; label?: string; onClose: () => void; onConfirm: (reason: string, done: () => void) => void }) {
  const [reason, setReason] = useState('');
  return (
    <Modal open onClose={onClose} title={title} sub={sub} width={440}
      footer={<div className="flex w-full justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} disabled={reason.trim().length < 3} onClick={() => onConfirm(reason, onClose)}>{action}</Button></div>}>
      <Field label={label} htmlFor="rm-reason" hint="At least 3 characters."><Textarea id="rm-reason" rows={2} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

const ACTION_TEXT: Record<string, string> = {
  'payroll.clock_in': 'Clocked in', 'payroll.clock_out': 'Clocked out', 'payroll.auto_closed': 'Closed at the shift limit',
  'payroll.shift_edited': 'Fixed', 'payroll.shift_added': 'Added', 'payroll.shift_deleted': 'Deleted',
};
const OUTCOME_TEXT: Record<string, string> = {
  clocked_in: 'clocked in', clocked_out: 'clocked out', returned: 'back at the warehouse', leaving_for_event: 'left for the event (clock kept running)',
  period_locked: 'not used: the pay period was already approved', too_late: 'not used: sent more than two days late', late_close: 'clocked out (the phone sent it late)',
};

function HistoryModal({ slug, tz, shift, onClose }: { slug: string; tz: string; shift: Shift; onClose: () => void }) {
  const [h, setH] = useState<Jsonify<ShiftHistory> | null>(null);
  useEffect(() => {
    let alive = true;
    shiftHistoryAction(slug, shift.id).then((r) => { if (alive && r.ok && r.data) setH(r.data as never); });
    return () => { alive = false; };
  }, [slug, shift.id]);
  return (
    <Modal open onClose={onClose} title="Shift history" sub={`${day(shift.workDate)} · every clock signal and change`} width={560}>
      {!h ? <p className="text-sm text-fg-2">Loading…</p> : (
        <div className="flex flex-col gap-4">
          <section>
            <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-fg-2">From the phone</h3>
            {h.events.length ? (
              <ul className="flex flex-col gap-1.5 text-[13px]">
                {h.events.map((e) => (
                  <li key={e.id} className="flex gap-2">
                    <span className="mono w-24 shrink-0 text-fg-2">{when(e.happenedAt, tz)}</span>
                    <span className="text-fg">
                      {e.kind === 'enter' ? 'Entered the warehouse zone' : e.kind === 'exit' ? 'Left the warehouse zone' : e.kind === 'switch_on' ? 'Pressed Clock in' : 'Pressed Clock out'}
                      {' → '}{OUTCOME_TEXT[e.outcome] ?? e.outcome.replace(/_/g, ' ')}
                      {e.distanceM != null ? <span className="text-fg-2"> · {e.distanceM} m from the warehouse{e.accuracyM != null ? ` (±${e.accuracyM} m)` : ''}</span> : e.kind !== 'exit' && <span className="text-fg-2"> · no GPS location sent</span>}
                      {new Date(e.receivedAt).getTime() - new Date(e.happenedAt).getTime() > 5 * 60_000 && <span className="text-fg-2"> · sent later (offline)</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-fg-2">None (added by a manager).</p>}
          </section>
          <section>
            <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-fg-2">Changes</h3>
            <ul className="flex flex-col gap-1.5 text-[13px]">
              {h.changes.map((c, i) => {
                const ch = (c.changes ?? {}) as { reason?: string };
                return (
                  <li key={i} className="flex gap-2">
                    <span className="mono w-24 shrink-0 text-fg-2">{when(c.at, tz)}</span>
                    <span className="text-fg">{ACTION_TEXT[c.action] ?? c.action}{c.name ? ` by ${c.name}` : c.actorType === 'system' ? ' automatically' : ''}{ch.reason ? <span className="text-fg-2"> · “{ch.reason}”</span> : null}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}
    </Modal>
  );
}

/** Every approval of this period: what was approved, on which rates, and any reopening with its reason. */
function ApprovalsModal({ slug, tz, period, currency, onClose }: { slug: string; tz: string; period: { start: string; end: string }; currency: string; onClose: () => void }) {
  const [list, setList] = useState<Jsonify<PeriodApprovals> | null>(null);
  useEffect(() => {
    let alive = true;
    periodApprovalsAction(slug, { start: period.start, end: period.end }).then((r) => { if (alive && r.ok && r.data) setList(r.data as never); });
    return () => { alive = false; };
  }, [slug, period.start, period.end]);
  return (
    <Modal open onClose={onClose} title="Approval history" sub={`${day(period.start)} – ${day(period.end)} · what was approved and the pay rates used`} width={620}>
      {!list ? <p className="text-sm text-fg-2">Loading…</p> : (
        <ol className="flex flex-col gap-4">
          {list.map((a) => (
            <li key={a.id} className="rounded-[var(--radius-control)] border border-subtle p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-fg">Approved {when(a.approvedAt, tz)}{a.approvedBy ? ` by ${a.approvedBy}` : ''}</span>
                {a.reopenedAt ? <Pill tone="neutral" dot={false}>Reopened</Pill> : <Pill tone="success" dot={false}>In force</Pill>}
                {a.exportedAt && <Pill tone="info" dot={false}>Exported {when(a.exportedAt, tz)}</Pill>}
                <span className="mono ms-auto font-bold text-fg">{money(a.snapshot?.totalCents ?? 0, a.snapshot?.currency ?? currency)}</span>
              </div>
              {a.reopenedAt && <p className="mt-1 text-[13px] text-fg-2">Reopened {when(a.reopenedAt, tz)}{a.reopenedBy ? ` by ${a.reopenedBy}` : ''}{a.reopenReason ? ` · “${a.reopenReason}”` : ''}</p>}
              <ul className="mt-2 flex flex-col gap-1 text-[13px]">
                {(a.snapshot?.people ?? []).map((x) => (
                  <li key={x.userId} className="flex flex-wrap gap-x-3">
                    <span className="min-w-32 font-semibold text-fg">{x.name}</span>
                    <span className="text-fg-2">
                      {x.ratesUsed.length ? x.ratesUsed.map((r) => `${money(r.rateCents, a.snapshot.currency)} ${PAY_TYPE_LABELS[r.payType as PayType].unit} from ${r.effectiveFrom}`).join('; ') : 'no rate'}
                    </span>
                    <span className="mono text-fg-2">{formatMinutes(x.minutes)}</span>
                    <span className="mono ms-auto text-fg">{money(x.totalCents, a.snapshot.currency)}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

/** Every decision on one short day (changes included). */
function ShortDayHistoryModal({ slug, tz, person, date, onClose }: { slug: string; tz: string; person: Person; date: string; onClose: () => void }) {
  const [rows, setRows] = useState<Jsonify<ShortDayHistory> | null>(null);
  useEffect(() => {
    let alive = true;
    shortDayHistoryAction(slug, person.userId, date).then((r) => { if (alive && r.ok && r.data) setRows(r.data as never); });
    return () => { alive = false; };
  }, [slug, person.userId, date]);
  return (
    <Modal open onClose={onClose} title={`${person.name}, ${day(date)}`} sub="Every decision on this short day, newest first." width={480}>
      {!rows ? <p className="text-sm text-fg-2">Loading…</p> : (
        <ol className="flex flex-col gap-2 text-[14px]">
          {rows.map((r) => (
            <li key={r.id} className="rounded-[var(--radius-control)] border border-subtle p-3">
              <p className="font-semibold text-fg">{r.decision === 'pay' ? 'Paid' : 'Not paid'} {r.inForce ? '' : '(changed later)'}</p>
              <p className="text-fg-2">“{r.note}”{r.decidedBy ? ` · ${r.decidedBy}` : ''}, {when(r.decidedAt, tz)}</p>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

// --- pay rates ----------------------------------------------------------------------------------

function Rates({ slug, readOnly, data }: { slug: string; readOnly: boolean; data: Data }) {
  const people = data.people.filter((x) => x.current);
  if (!people.length) return <EmptyState title="No coaches or crew yet" sub="Invite them in Team & roles with the Coach or Crew role." />;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[14px] text-fg-2">Each person’s pay starts on a date, so a raise never changes hours already worked. Every change is kept in their rate history. Overtime applies to hourly pay only.</p>
      {people.map((x) => <RateCard key={x.userId} slug={slug} readOnly={readOnly} person={x} currency={data.currency} today={data.today} />)}
    </div>
  );
}

function RateCard({ slug, readOnly, person, currency, today }: { slug: string; readOnly: boolean; person: Person; currency: string; today: string }) {
  const { act, pending } = useAct();
  const current = person.rates.find((r) => r.effectiveFrom <= today) ?? null;
  const [v, setV] = useState({ payType: (current?.payType ?? 'hourly') as PayType, rate: current ? String(current.rateCents / 100) : '', overtimeExempt: current?.overtimeExempt ?? false, effectiveFrom: today, note: '' });
  const [history, setHistory] = useState(false);
  const [remove, setRemove] = useState<Person['rates'][number] | null>(null);
  const n = Number(v.rate);
  const rateError = v.rate === '' ? null : !/^\d+(\.\d{0,2})?$/.test(v.rate) || !Number.isFinite(n) ? 'Enter an amount like 20 or 22.50.' : n <= 0 ? 'Enter an amount above 0.' : n > 1_000_000 ? 'That is more than 1,000,000. Check the amount.' : null;
  const save = () => act(() => setPayRateAction(slug, { userId: person.userId, payType: v.payType, rate: n, overtimeExempt: v.overtimeExempt, effectiveFrom: v.effectiveFrom, note: v.note || null }), () => setV({ ...v, note: '' }));
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Avatar name={person.name} src={person.image} size={36} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-fg">{person.name}</p>
          <p className="text-[13px] text-fg-2"><span className="capitalize">{person.role}</span> · {current ? `${formatMoney(current.rateCents, currency)} ${PAY_TYPE_LABELS[current.payType as PayType].unit}${current.overtimeExempt ? ' · no overtime' : ''}` : 'No pay set'}</p>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Field label="Pay type" htmlFor={`pt-${person.userId}`}>
          <Select id={`pt-${person.userId}`} value={v.payType} onChange={(e) => setV({ ...v, payType: e.target.value as PayType })}>
            {PAY_TYPES.map((t) => <option key={t} value={t}>{PAY_TYPE_LABELS[t].label}</option>)}
          </Select>
        </Field>
        <Field label={`Rate ${PAY_TYPE_LABELS[v.payType].unit}`} htmlFor={`pr-${person.userId}`} error={rateError ?? undefined}>
          <Input id={`pr-${person.userId}`} inputMode="decimal" mono value={v.rate} placeholder="0.00" aria-invalid={!!rateError} onChange={(e) => setV({ ...v, rate: e.target.value.replace(/[^0-9.]/g, '') })} />
        </Field>
        <Field label="Starting" htmlFor={`pe-${person.userId}`} hint="Pay for hours from this date on.">
          <Input id={`pe-${person.userId}`} type="date" value={v.effectiveFrom} onChange={(e) => setV({ ...v, effectiveFrom: e.target.value })} />
        </Field>
        <Field label="Note" htmlFor={`pn-${person.userId}`} optional className="sm:col-span-3" hint="Kept in the rate history, for example “Raise after 6 months”.">
          <Input id={`pn-${person.userId}`} value={v.note} maxLength={300} onChange={(e) => setV({ ...v, note: e.target.value })} />
        </Field>
        <div className="flex flex-col justify-end gap-3">
          {v.payType === 'hourly' && <Toggle checked={v.overtimeExempt} onChange={(o) => setV({ ...v, overtimeExempt: o })} label="No overtime" sub="Exempt, or a contractor" />}
          <Button pending={pending} disabled={readOnly || v.rate === '' || !!rateError || !v.effectiveFrom} onClick={save}>Save pay</Button>
        </div>
      </div>
      {person.rates.length > 0 && (
        <div className="mt-4 border-t border-subtle pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-semibold text-fg">Rates in force</h3>
            <Button variant="ghost" className="ms-auto" icon={<History className="size-4" />} onClick={() => setHistory(true)}>Rate history</Button>
          </div>
          <ul className="mt-1 flex flex-col">
            {person.rates.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 text-[14px]">
                <span className="mono whitespace-nowrap text-fg-2">from {r.effectiveFrom}</span>
                <span className="text-fg">{formatMoney(r.rateCents, currency)} {PAY_TYPE_LABELS[r.payType as PayType].unit}{r.overtimeExempt ? ' · no overtime' : ''}</span>
                <Button variant="ghost" className="ms-auto" disabled={readOnly} onClick={() => setRemove(r)}>Remove</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {history && <RateHistoryModal slug={slug} person={person} currency={currency} onClose={() => setHistory(false)} />}
      {remove && (
        <ConfirmModal
          title="Remove this rate?"
          sub={`${formatMoney(remove.rateCents, currency)} ${PAY_TYPE_LABELS[remove.payType as PayType].unit} from ${remove.effectiveFrom}. It stays in the rate history; pay from that date uses the rate before it.`}
          action="Remove rate" danger onClose={() => setRemove(null)} onConfirm={() => act(() => deletePayRateAction(slug, remove.id))}
        />
      )}
    </Card>
  );
}

/** Every rate the person has had: set by whom and when, replaced or removed by whom and when. */
function RateHistoryModal({ slug, person, currency, onClose }: { slug: string; person: Person; currency: string; onClose: () => void }) {
  const [rows, setRows] = useState<Jsonify<PayRateHistory> | null>(null);
  useEffect(() => {
    let alive = true;
    payRateHistoryAction(slug, person.userId).then((r) => { if (alive && r.ok && r.data) setRows(r.data as never); });
    return () => { alive = false; };
  }, [slug, person.userId]);
  const at = (d: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(d));
  return (
    <Modal open onClose={onClose} title={`${person.name}’s rate history`} sub="Every pay rate, newest change first. Approved pay periods keep the rates they were paid on." width={600}>
      {!rows ? <p className="text-sm text-fg-2">Loading…</p> : !rows.length ? <p className="text-sm text-fg-2">No rates yet.</p> : (
        <ol className="flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.id} className="rounded-[var(--radius-control)] border border-subtle p-3 text-[14px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-fg">{formatMoney(r.rateCents, currency)} {PAY_TYPE_LABELS[r.payType].unit}{r.overtimeExempt ? ' · no overtime' : ''}</span>
                <span className="text-fg-2">from {r.effectiveFrom}</span>
                <span className="ms-auto">{r.inForce ? <Pill tone="success" dot={false}>In force</Pill> : <Pill tone="neutral" dot={false}>{r.endReason === 'replaced' ? 'Replaced' : 'Removed'}</Pill>}</span>
              </div>
              <p className="mt-1 text-[13px] text-fg-2">Set {at(r.createdAt)}{r.createdBy ? ` by ${r.createdBy}` : ''}{r.note ? ` · “${r.note}”` : ''}</p>
              {r.endedAt && <p className="text-[13px] text-fg-2">{r.endReason === 'replaced' ? 'Replaced' : 'Removed'} {at(r.endedAt)}{r.endedBy ? ` by ${r.endedBy}` : ''}</p>}
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

// --- settings -----------------------------------------------------------------------------------

const AUTO_LABEL: Record<(typeof AUTO_CLOCK_IN)[number], string> = {
  event_days: 'Event days only (recommended)',
  always: 'Every time they arrive',
  off: 'Never (Clock in button only)',
};

/** A number typed into a text field: kept as typed ("1." stays "1."), read as a number on save. */
function NumField({ id, label, hint, value, onChange, decimal }: { id: string; label: string; hint?: string; value: number; onChange: (n: number) => void; decimal?: boolean }) {
  const [text, setText] = useState(String(value));
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input
        id={id} mono inputMode={decimal ? 'decimal' : 'numeric'} value={text}
        onChange={(e) => {
          const t = e.target.value.replace(decimal ? /[^0-9.]/g : /[^0-9]/g, '').replace(/(\..*)\./g, '$1');
          setText(t);
          onChange(t === '' || t === '.' ? Number.NaN : Number(t));
        }}
      />
    </Field>
  );
}

/** Local checks with plain messages (the server checks the same). */
function settingsErrors(v: PayrollSettings): string[] {
  const out: string[] = [];
  const bad = (n: number, lo: number, hi: number) => !Number.isFinite(n) || n < lo || n > hi;
  if (bad(v.radiusMeters, 50, 2000)) out.push('Clock-in zone radius: enter 50 to 2,000 meters.');
  if (bad(v.maxShiftHours, 4, 24)) out.push('Longest shift: enter 4 to 24 hours.');
  if (bad(v.autoBreak.afterHours, 0, 24)) out.push('Unpaid break after: enter 0 to 24 hours.');
  if (bad(v.autoBreak.minutes, 0, 120)) out.push('Break length: enter 0 to 120 minutes.');
  if (bad(v.dayRateMinHours, 0, 24)) out.push('Day rate, ask before paying a day under: enter 0 to 24 hours.');
  if (v.overtime.enabled) {
    if (bad(v.overtime.weeklyHours, 1, 168)) out.push('Overtime after hours per week: enter 1 to 168.');
    if (bad(v.overtime.dailyHours, 0, 24)) out.push('Overtime after hours per day: enter 0 to 24.');
    if (bad(v.overtime.multiplier, 1, 3)) out.push('Overtime rate: enter 1 to 3 (1.5 is time and a half).');
  }
  return out;
}

function SettingsForm({ slug, readOnly, initial }: { slug: string; readOnly: boolean; initial: PayrollSettings }) {
  const { act, pending } = useAct();
  const [v, setV] = useState<PayrollSettings>(initial);
  // Never defaulted: until the owner has chosen these once, they start empty and must be picked.
  const firstSetup = !initial.setupConfirmed;
  const [chosen, setChosen] = useState({ period: !firstSetup, overtime: !firstSetup, showPay: !firstSetup });
  const set = <K extends keyof PayrollSettings>(k: K, x: PayrollSettings[K]) => setV({ ...v, [k]: x });
  const errors = settingsErrors(v);
  const missing = [!chosen.period && 'the pay period', !chosen.overtime && 'overtime', !chosen.showPay && 'whether coaches see their pay'].filter(Boolean) as string[];
  const blocked = v.enabled && missing.length > 0;
  const save = () => act(() => savePayrollSettingsAction(slug, { ...v, setupConfirmed: v.setupConfirmed || missing.length === 0 }));
  return (
    <div className="flex flex-col gap-5">
      <Card className="p-5">
        <Toggle checked={v.enabled} onChange={(x) => set('enabled', x)} label="Track coach and crew hours" sub="Turns on the Hours tab in the coach portal and the clock in the Rent Hatch Coach app. Turning it off closes anyone still on the clock." />
      </Card>

      <Card className="flex flex-col gap-5 p-5">
        <h2 className="font-display text-lg font-bold text-fg">Pay periods and overtime</h2>
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <Field label="Pay period" htmlFor="ps-period" error={!chosen.period && blocked ? 'Choose how often you pay.' : undefined}>
            <Select id="ps-period" value={chosen.period ? v.period : ''} onChange={(e) => { setChosen({ ...chosen, period: true }); set('period', e.target.value as PayrollSettings['period']); }}>
              {!chosen.period && <option value="" disabled>Choose…</option>}
              {PAY_PERIODS.map((k) => <option key={k} value={k}>{PAY_PERIOD_LABELS[k]}</option>)}
            </Select>
          </Field>
          {v.period === 'biweekly' && chosen.period && (
            <Field label="A period starts on" htmlFor="ps-anchor" hint="Any first day of a two-week period.">
              <Input id="ps-anchor" type="date" value={v.periodAnchor} onChange={(e) => set('periodAnchor', e.target.value)} />
            </Field>
          )}
          <Field label="Work week starts" htmlFor="ps-week" hint="Weekly overtime counts from this day.">
            <Select id="ps-week" value={v.weekStartsOn} onChange={(e) => set('weekStartsOn', e.target.value as PayrollSettings['weekStartsOn'])}>
              {WEEK_DAYS.map((d) => <option key={d} value={d}>{d[0]!.toUpperCase() + d.slice(1)}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Overtime on hourly pay" htmlFor="ps-ot" error={!chosen.overtime && blocked ? 'Choose whether you pay overtime.' : undefined} hint="US federal rule: 1.5× after 40 hours in a work week. You can mark a person “No overtime” on Pay rates.">
          <Select id="ps-ot" value={chosen.overtime ? (v.overtime.enabled ? 'yes' : 'no') : ''} onChange={(e) => { setChosen({ ...chosen, overtime: true }); set('overtime', { ...v.overtime, enabled: e.target.value === 'yes' }); }}>
            {!chosen.overtime && <option value="" disabled>Choose…</option>}
            <option value="yes">Pay overtime</option>
            <option value="no">No overtime</option>
          </Select>
        </Field>
        {v.overtime.enabled && chosen.overtime && (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
            <NumField id="ps-ot-week" label="After hours per week" value={v.overtime.weeklyHours} decimal onChange={(n) => set('overtime', { ...v.overtime, weeklyHours: n })} />
            <NumField id="ps-ot-day" label="After hours per day" hint="0 = no daily overtime." value={v.overtime.dailyHours} decimal onChange={(n) => set('overtime', { ...v.overtime, dailyHours: n })} />
            <NumField id="ps-ot-x" label="Overtime rate (× hourly)" hint="1.5 = time and a half." value={v.overtime.multiplier} decimal onChange={(n) => set('overtime', { ...v.overtime, multiplier: n })} />
          </div>
        )}
        <Field label="Coaches see their estimated pay" htmlFor="ps-show" error={!chosen.showPay && blocked ? 'Choose what coaches see.' : undefined}>
          <Select id="ps-show" value={chosen.showPay ? (v.showPayToCoach ? 'yes' : 'no') : ''} onChange={(e) => { setChosen({ ...chosen, showPay: true }); set('showPayToCoach', e.target.value === 'yes'); }}>
            {!chosen.showPay && <option value="" disabled>Choose…</option>}
            <option value="yes">Yes, hours and estimated pay</option>
            <option value="no">No, hours only</option>
          </Select>
        </Field>
        <Toggle checked={v.requireApproval} onChange={(x) => set('requireApproval', x)} label="Approve a period before exporting it" sub="Approving locks its shifts and the pay rates it used until you reopen it." />
        <NumField id="ps-day-min" label="Day rate: ask before paying a day under (hours)" hint="A shorter day is paid only when you approve it, with a note. 0 = always pay the full day." value={v.dayRateMinHours} decimal onChange={(n) => set('dayRateMinHours', n)} />
      </Card>

      <Card className="flex flex-col gap-5 p-5">
        <h2 className="font-display text-lg font-bold text-fg">How hours are logged</h2>
        <Field label="Clock in by itself at the warehouse" htmlFor="ps-auto" hint="Needs the Rent Hatch Coach app with location set to “Always”. The Clock in button always works and checks they are at a warehouse.">
          <Select id="ps-auto" value={v.autoClockIn} onChange={(e) => set('autoClockIn', e.target.value as PayrollSettings['autoClockIn'])}>
            {AUTO_CLOCK_IN.map((k) => <option key={k} value={k}>{AUTO_LABEL[k]}</option>)}
          </Select>
        </Field>
        <Field label="Stop the clock by itself" htmlFor="ps-out" hint="After the Close-Out checklist of their last event. Leaving for the venue never stops the clock.">
          <Select id="ps-out" value={v.clockOut} onChange={(e) => set('clockOut', e.target.value as PayrollSettings['clockOut'])}>
            <option value="leave_after_return">When they leave the warehouse (unloading is paid)</option>
            <option value="arrive_back">When they get back to the warehouse</option>
          </Select>
        </Field>
        <Field label="Clock out button" htmlFor="ps-manual">
          <Select id="ps-manual" value={v.manualClockOut} onChange={(e) => set('manualClockOut', e.target.value as PayrollSettings['manualClockOut'])}>
            <option value="anywhere_flagged">Anywhere (flagged if away)</option>
            <option value="warehouse_only">Only at a warehouse</option>
          </Select>
        </Field>
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <NumField id="ps-radius" label="Clock-in zone radius (meters)" hint="Around each location’s map pin, 50 to 2,000. A location can set its own." value={v.radiusMeters} onChange={(n) => set('radiusMeters', n)} />
          <NumField id="ps-max" label="Longest shift (hours)" hint="A shift with no clock-out stops here and is flagged." value={v.maxShiftHours} decimal onChange={(n) => set('maxShiftHours', n)} />
          <Field label="Round each shift to" htmlFor="ps-round">
            <Select id="ps-round" value={String(v.roundingMinutes)} onChange={(e) => set('roundingMinutes', Number(e.target.value))}>
              {ROUNDING_STEPS.map((n) => <option key={n} value={n}>{n === 0 ? 'Exact minutes' : `Nearest ${n} min`}</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <NumField id="ps-break-after" label="Unpaid break after (hours)" hint="0 = no automatic break." value={v.autoBreak.afterHours} decimal onChange={(n) => set('autoBreak', { ...v.autoBreak, afterHours: n })} />
          <NumField id="ps-break-min" label="Break length (minutes)" value={v.autoBreak.minutes} onChange={(n) => set('autoBreak', { ...v.autoBreak, minutes: n })} />
        </div>
      </Card>

      {(errors.length > 0 || blocked) && (
        <Notice kind="warning">
          {blocked && <p>Before turning payroll on, choose {missing.join(', ')}.</p>}
          {errors.map((e) => <p key={e}>{e}</p>)}
        </Notice>
      )}
      <div className="flex justify-end">
        <Button size="lg" pending={pending} disabled={readOnly || errors.length > 0 || blocked} onClick={save}>Save payroll settings</Button>
      </div>
      <p className="text-[13px] text-fg-2">{v.overtime.enabled && Number.isFinite(v.overtime.weeklyHours) ? `Hours over ${decimalHours(v.overtime.weeklyHours * 60)} in a week are overtime. ` : ''}Rent Hatch works out pay; it does not send money. Export the CSV for QuickBooks Payroll, Gusto or however you pay.</p>
    </div>
  );
}
