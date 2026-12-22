'use client';

import { MapPin, Smartphone, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { formatMinutes } from '@rental/core';
import { Button, Card, cx, Notice } from '@rental/ui';
import { clockSwitchAction } from '@/server/actions/payroll';
import { getFix } from './gps';
import { appInfo, onAppMessage, toApp, type AppInfo } from './native';

export type ClockState = {
  open: { startedAt: string; locationName: string | null; startSource: string; returnedAt: string | null } | null;
  rules: { autoClockIn: 'event_days' | 'always' | 'off'; clockOut: 'leave_after_return' | 'arrive_back'; manualClockOut: 'anywhere_flagged' | 'warehouse_only' };
  today: { events: number; pending: number };
  warehouses: { id: string; name: string }[];
};

const time = (d: string, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(d));

/** Ticks once a minute while on the clock. */
function useElapsed(since: string | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, [since]);
  return since ? Math.max(0, Math.round((now - new Date(since).getTime()) / 60_000)) : 0;
}

/** What starts and stops the clock today, in one line. */
function ruleText(s: ClockState, app: AppInfo | null) {
  const auto = s.rules.autoClockIn;
  const out = s.rules.manualClockOut === 'warehouse_only' ? 'Clock out with the button at the warehouse.' : 'You can clock out with the button anywhere; if you are away from the warehouse, your manager sees where.';
  if (auto === 'off') return `Tap Clock in when you get to the warehouse, and Clock out when you finish. ${out}`;
  const start = auto === 'event_days' ? (s.today.events ? 'starts by itself when you reach the warehouse today' : 'starts by itself on days you have an event') : 'starts by itself when you reach the warehouse';
  const stop = s.rules.clockOut === 'leave_after_return'
    ? 'stops when you leave the warehouse after you finish the Close-Out checklist for your last event'
    : 'stops when you get back to the warehouse after you finish the Close-Out checklist for your last event';
  return `${app ? 'Your' : 'With the Rent Hatch Coach app, your'} clock ${start}, and ${stop}. ${out}`;
}

/** The "Always" banner, by what the phone allows (the app only clocks in by itself with "Always"). */
function permissionText(p: AppInfo['permission']) {
  if (p === 'denied') return { title: 'Location is off for this app', body: 'Turn it on and choose “Always”, or tap Clock in when you reach the warehouse.' };
  if (p === 'foreground') return { title: 'Set location to “Always” for automatic clock-in', body: 'Right now the app can only clock you in while it is open on your screen.' };
  return { title: 'Allow location “Always” for automatic clock-in', body: 'The app has not asked yet. Until you allow it, tap Clock in when you reach the warehouse.' };
}

/** Why the manager can see where the coach was. */
export const PRIVACY_TEXT = 'Your manager sees when you clock in and out and where you were at those moments, and when your phone enters or leaves the warehouse zone. The app does not track where you go in between.';

/** The on-the-clock card with the Clock in / Clock out switch (GPS checked at the warehouse). */
export function ClockCard({ slug, tz, state, readOnly, compact }: { slug: string; tz: string; state: ClockState; readOnly: boolean; compact?: boolean }) {
  const router = useRouter();
  const [app, setApp] = useState<AppInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'success' | 'danger'; text: string } | null>(null);
  const open = state.open;
  const mins = useElapsed(open?.startedAt ?? null);

  useEffect(() => {
    setApp(appInfo());
    // The app sent a geofence event (or the permission changed): show the new state.
    return onAppMessage((m) => { if (m.type === 'clock' || m.type === 'permission') { setApp(appInfo()); router.refresh(); } });
  }, [router]);

  const running = useRef(false);
  const toggle = async () => {
    // A double tap must not send a second clock-in (it would answer "already clocked in").
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMsg(null);
    const fix = await getFix(20_000);
    const r = await clockSwitchAction(slug, !open, fix);
    setBusy(false);
    running.current = false;
    if (r.ok) {
      setMsg({ kind: 'success', text: r.message ?? (open ? 'Clocked out.' : 'Clocked in.') });
      if (app) toApp({ type: 'refresh' });
      router.refresh();
    } else {
      setMsg({ kind: 'danger', text: fix ? r.error : `${r.error} If your phone asked for location, choose Allow.` });
    }
  };

  const needAlways = app && state.rules.autoClockIn !== 'off' && app.permission !== 'always';
  const perm = needAlways ? permissionText(app.permission) : null;
  // Off the clock on an event day with automatic clock-in: say what to do if it did not start.
  const autoHint = !open && state.rules.autoClockIn !== 'off' && state.today.pending > 0;
  return (
    <Card className={cx('overflow-hidden', compact && 'anim-rise')}>
      <div className={cx('flex items-center gap-4 p-4', open ? 'bg-success-bg' : 'bg-surface')}>
        <span className={cx('relative grid size-14 shrink-0 place-items-center rounded-full', open ? 'bg-success text-white dark:text-night' : 'bg-sunken text-fg-3')} aria-hidden="true">
          {open && <span className="anim-halo absolute inset-0 rounded-full bg-success/40" />}
          <span className="relative flex flex-col items-center font-display text-[14px] font-bold leading-[1.1]">{open ? formatMinutes(mins).split(' ').map((part) => <span key={part}>{part}</span>) : 'Off'}</span>
        </span>
        <div className="min-w-0 flex-1">
          <p className={cx('font-display text-lg font-bold leading-tight', open ? 'text-success-fg' : 'text-fg')}>{open ? 'On the clock' : 'Off the clock'}</p>
          <p className="mt-0.5 text-[13px] text-fg-2">
            {open
              ? `Since ${time(open.startedAt, tz)}${open.locationName ? ` · ${open.locationName}` : ''}${open.startSource === 'geofence' ? ' · automatic' : ''}`
              : state.today.events ? `${state.today.events} event${state.today.events === 1 ? '' : 's'} today` : 'No event assigned today'}
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-3 border-t border-subtle p-4">
        <Button
          size="lg"
          variant={open ? 'secondary' : 'primary'}
          className="w-full"
          pending={busy}
          disabled={readOnly || busy}
          icon={<MapPin className="size-4" />}
          onClick={toggle}
        >
          {busy ? 'Checking your location…' : open ? 'Clock out' : 'Clock in'}
        </Button>
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        {!state.warehouses.length && <Notice kind="warning">No warehouse has a map pin yet, so clocking in can’t check where you are. Ask your manager to set each location’s address.</Notice>}
        {autoHint && !msg && <p className="text-[14px] text-fg-2">Not clocked in by itself? Tap <strong>Clock in</strong> when you are at the warehouse.</p>}
        {perm && (
          <div className="flex items-start gap-2 rounded-[var(--radius-control)] bg-warning-bg p-3 text-[14px] text-warning-fg" role="status">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{perm.title}</p>
              <p className="mt-0.5">{perm.body}</p>
              <button type="button" className="mt-1 inline-flex min-h-11 items-center font-semibold underline" onClick={() => toApp({ type: 'request-permission' })}>Open location settings</button>
            </div>
          </div>
        )}
        {!compact && (
          <div className="flex flex-col gap-2 text-[13px] leading-relaxed text-fg-2">
            <p className="flex items-start gap-2">
              <Smartphone className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{ruleText(state, app)}</span>
            </p>
            <p className="flex items-start gap-2">
              <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{PRIVACY_TEXT}</span>
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}
