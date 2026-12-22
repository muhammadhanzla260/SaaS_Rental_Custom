'use client';

import { ChevronLeft, ChevronRight, MapPin, Smartphone, ToggleRight, UserCog } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { formatMinutes, formatMoney, PAY_TYPE_LABELS, type PayType } from '@rental/core';
import type { CoachHours } from '@rental/db';
import { Button, Card, cx, EmptyState, Modal, Notice, Pill } from '@rental/ui';
import { unpairMyDeviceAction } from '@/server/actions/payroll';
import { ClockCard } from '../clock-card';
import { appInfo, toApp } from '../native';

type Jsonify<T> = T extends Date ? string : T extends (infer U)[] ? Jsonify<U>[] : T extends object ? { [K in keyof T]: Jsonify<T[K]> } : T;
type Data = Jsonify<CoachHours>;
type Shift = Data['days'][number]['shifts'][number];

const time = (d: string, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(d));
const dayLabel = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
const rangeLabel = (a: string, b: string) => `${dayLabel(a)} – ${dayLabel(b)}`;

export const FLAG_LABEL: Record<string, { label: string; tone: 'warning' | 'info' | 'neutral' | 'danger' }> = {
  unscheduled: { label: 'No event that day', tone: 'neutral' },
  clock_out_away: { label: 'Clocked out away from the warehouse', tone: 'warning' },
  auto_closed: { label: 'Clock-out missed: stopped at the shift limit', tone: 'danger' },
  edited: { label: 'Changed by your manager', tone: 'info' },
  added_by_manager: { label: 'Added by your manager', tone: 'info' },
  weak_gps: { label: 'Weak GPS signal', tone: 'neutral' },
  no_gps: { label: 'Clocked in without GPS', tone: 'neutral' },
  late_signal: { label: 'Phone sent it late', tone: 'neutral' },
  closed_payroll_off: { label: 'Clocked out: payroll turned off', tone: 'neutral' },
};

const SOURCE = {
  geofence: { icon: MapPin, label: 'Automatic (warehouse)' },
  switch: { icon: ToggleRight, label: 'Clock button' },
  manager: { icon: UserCog, label: 'Manager' },
  auto_limit: { icon: UserCog, label: 'Closed at the shift limit' },
} as const;

function SourceIcon({ source }: { source: string | null }) {
  const s = SOURCE[(source ?? 'switch') as keyof typeof SOURCE] ?? SOURCE.switch;
  return <s.icon className="size-3.5 text-fg-2" aria-label={s.label} />;
}

function ShiftRow({ s, tz }: { s: Shift; tz: string }) {
  return (
    <li className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-2">
        <span className="flex items-center gap-1"><SourceIcon source={s.startSource} /><span className="mono text-[15px] font-semibold text-fg">{time(s.startedAt, tz)}</span></span>
        <span className="text-fg-2">–</span>
        <span className="flex items-center gap-1">
          {s.endedAt ? <><SourceIcon source={s.endSource} /><span className="mono text-[15px] font-semibold text-fg">{time(s.endedAt, tz)}</span></> : <span className="text-[13px] font-semibold text-success-fg">now</span>}
        </span>
        <span className="mono ms-auto text-[15px] font-bold text-fg">{formatMinutes(s.minutes)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-fg-2">
        {s.locationName && <span>{s.locationName}</span>}
        {s.overtimeMinutes > 0 && <Pill tone="violet" dot={false}>{formatMinutes(s.overtimeMinutes)} overtime</Pill>}
        {s.status === 'approved' && <Pill tone="success" dot={false}>Approved</Pill>}
        {s.flags.map((f) => FLAG_LABEL[f] && <Pill key={f} tone={FLAG_LABEL[f]!.tone} dot={false}>{FLAG_LABEL[f]!.label}</Pill>)}
      </div>
      {s.flags.includes('auto_closed') && <p className="text-[12px] text-danger-fg">The clock ran too long without a clock-out, so it stopped at the limit. Tell your manager your real finish time.</p>}
      {s.note && <p className="text-[12px] text-fg-2">Note: {s.note}</p>}
    </li>
  );
}

export function HoursView({ slug, tz, readOnly, data }: { slug: string; tz: string; readOnly: boolean; data: Data }) {
  const router = useRouter();
  const [removing, setRemoving] = useState<string | null>(null);
  const base = `/coach/${slug}/hours`;
  const off = data.period.offset;

  if (!data.enabled) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-2xl font-bold tracking-tight text-fg">Hours</h1>
        <EmptyState title="Hours aren’t tracked here yet" sub="Your manager turns on payroll in Rent Hatch. Then your hours show up on this page." />
      </div>
    );
  }

  const [confirm, setConfirm] = useState<Data['devices'][number] | null>(null);
  const remove = async (d: Data['devices'][number]) => {
    setRemoving(d.id);
    const r = await unpairMyDeviceAction(slug, d.id);
    setRemoving(null);
    if (!r.ok) return;
    // Only tell this app it is unpaired when the phone removed is this one.
    const app = appInfo();
    if (app && app.platform === d.platform && (app.label ?? null) === (d.label ?? null)) toApp({ type: 'unpaired' });
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-display text-2xl font-bold tracking-tight text-fg">Hours</h1>

      {off === 0 && <ClockCard slug={slug} tz={tz} readOnly={readOnly} state={data as never} />}

      <Card className="p-4">
        <div className="flex items-center gap-2">
          <Link href={`${base}?p=${off - 1}`} className="press grid size-11 place-items-center rounded-full bg-sunken text-fg" aria-label="Previous pay period"><ChevronLeft className="size-5" /></Link>
          <div className="min-w-0 flex-1 text-center">
            <p className="text-[12px] font-semibold uppercase tracking-wide text-fg-2">{off === 0 ? 'This pay period' : off === -1 ? 'Last pay period' : 'Pay period'}</p>
            <p className="truncate font-display text-[15px] font-bold text-fg">{rangeLabel(data.period.start, data.period.end)}</p>
          </div>
          {off < 0 ? (
            <Link href={off + 1 === 0 ? base : `${base}?p=${off + 1}`} className="press grid size-11 place-items-center rounded-full bg-sunken text-fg" aria-label="Next pay period"><ChevronRight className="size-5" /></Link>
          ) : <span className="size-11" />}
        </div>
        <dl className={cx('mt-4 grid gap-2', data.pay ? 'grid-cols-3' : 'grid-cols-2')}>
          <div className="rounded-[var(--radius-control)] bg-sunken p-3 text-center">
            <dt className="text-[12px] font-semibold uppercase tracking-wide text-fg-2">Hours</dt>
            <dd className="mono mt-1 text-lg font-bold text-fg">{formatMinutes(data.totals.minutes)}</dd>
          </div>
          <div className="rounded-[var(--radius-control)] bg-sunken p-3 text-center">
            <dt className="text-[12px] font-semibold uppercase tracking-wide text-fg-2">Overtime</dt>
            <dd className="mono mt-1 text-lg font-bold text-fg">{formatMinutes(data.totals.overtimeMinutes)}</dd>
          </div>
          {data.pay && (
            <div className="rounded-[var(--radius-control)] bg-sunken p-3 text-center">
              <dt className="text-[12px] font-semibold uppercase tracking-wide text-fg-2">Est. pay</dt>
              <dd className="mono mt-1 text-lg font-bold text-fg">{formatMoney(data.pay.totalCents, data.currency)}</dd>
            </div>
          )}
        </dl>
        <p className="mt-3 text-center text-[12px] text-fg-2">
          {data.totals.days} day{data.totals.days === 1 ? '' : 's'} · {data.totals.events} event{data.totals.events === 1 ? '' : 's'}
          {data.pay?.payType && data.pay.rateCents != null && ` · ${formatMoney(data.pay.rateCents, data.currency)} ${PAY_TYPE_LABELS[data.pay.payType as PayType].unit}`}
          {data.period.approved && ' · approved'}
        </p>
        {data.pay?.missingRate && <Notice kind="info" className="mt-3">Your pay rate isn’t set yet, so pay shows as zero. Your hours still count.</Notice>}
        {data.shortDays.filter((d) => d.decision === 'pending').map((d) => (
          <Notice key={d.date} kind="info" className="mt-3">{dayLabel(d.date)}: {formatMinutes(d.minutes)} on the day rate. A short day is paid once your manager approves it.</Notice>
        ))}
        {data.shortDays.filter((d) => d.decision === 'no_pay').map((d) => (
          <Notice key={d.date} kind="warning" className="mt-3">{dayLabel(d.date)}: your manager chose not to pay this short day. Ask them if that looks wrong.</Notice>
        ))}
      </Card>

      {data.days.length ? (
        data.days.map((d) => (
          <Card key={d.date} className="p-4">
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="font-display text-[15px] font-bold text-fg">{dayLabel(d.date)}</h2>
              <span className="mono text-[13px] font-semibold text-fg-2">{formatMinutes(d.shifts.reduce((n, s) => n + s.minutes, 0))}</span>
            </div>
            <ul className="divide-y divide-subtle">{d.shifts.map((s) => <ShiftRow key={s.id} s={s} tz={tz} />)}</ul>
          </Card>
        ))
      ) : (
        <p className="py-6 text-center text-sm text-fg-2">No hours in this pay period.</p>
      )}

      {off === 0 && data.devices.length > 0 && (
        <Card className="p-4">
          <h2 className="font-display text-[15px] font-bold text-fg">Paired phones</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {data.devices.map((d) => (
              <li key={d.id} className="flex items-center gap-3">
                <Smartphone className="size-4 text-fg-2" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-fg">{d.label || (d.platform === 'ios' ? 'iPhone' : 'Android phone')}</p>
                  <p className="text-[12px] text-fg-2">Location: {d.permission === 'always' ? 'Always (automatic clock-in on)' : d.permission === 'foreground' ? 'Only while open' : d.permission ?? 'not reported'}</p>
                </div>
                <Button variant="ghost" pending={removing === d.id} disabled={readOnly} onClick={() => setConfirm(d)}>Remove</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {confirm && (
        <Modal
          open onClose={() => setConfirm(null)} title="Remove this phone?" width={420}
          sub="Automatic clock-in stops on it. You can still use the Clock in button, and pair it again by signing in to the app."
          footer={<div className="flex w-full justify-end gap-2"><Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button><Button variant="danger" onClick={() => { const d = confirm; setConfirm(null); void remove(d); }}>Remove phone</Button></div>}
        >
          <p className="text-[14px] text-fg-2">{confirm.label || (confirm.platform === 'ios' ? 'iPhone' : 'Android phone')}</p>
        </Modal>
      )}
    </div>
  );
}
