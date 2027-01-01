'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { ACTIVE_ROW, activeMeter, MIN_ACTIVE_MS } from '@/lib/activity-human';

/**
 * Sends what a signed-in person does in the browser to the platform activity log (/api/activity):
 * pages opened (and how long the person actually worked on them), clicks on buttons, links, tabs and switches (their label
 * only), every message shown on screen (toasts), browser errors and crashed pages. Typed values are
 * never read. Batched; flushed every 5 s and when the page is hidden.
 *
 * Only what a person does is logged. Connection drops and tab switches are not, and time on a page
 * counts only while the tab is visible and being used (lib/activity-human.ts), so a browser left open
 * overnight adds nothing.
 */

type ClientEvent = {
  at: number; kind: 'page' | 'click' | 'ui' | 'client_error'; name: string; outcome?: 'ok' | 'fail' | 'error' | 'info';
  message?: string | null; path?: string | null; durationMs?: number | null; meta?: Record<string, unknown>;
};

const MAX_QUEUE = 200;
const CLICKABLE = 'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="checkbox"], [role="radio"], [role="option"], summary, input[type="checkbox"], input[type="radio"], input[type="submit"], select';

/** A short, human label for what was clicked: its accessible name, never a typed value. */
function labelOf(el: Element): string {
  const aria = el.getAttribute('aria-label') || el.getAttribute('title');
  if (aria) return aria.trim().slice(0, 80);
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const t = document.getElementById(labelledBy.split(' ')[0]!)?.textContent;
    if (t?.trim()) return t.trim().slice(0, 80);
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) {
    const id = el.id;
    const lab = (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent) || el.closest('label')?.textContent || el.name;
    return (lab || el.type || 'field').trim().replace(/\s+/g, ' ').slice(0, 80);
  }
  const text = (el as HTMLElement).innerText || el.textContent || '';
  return text.trim().replace(/\s+/g, ' ').slice(0, 80) || el.tagName.toLowerCase();
}

/** Where on the screen: the nearest dialog, section heading or page title. */
function placeOf(el: Element): string | null {
  const dialog = el.closest('[role="dialog"], dialog');
  const heading = (dialog ?? el.closest('section, form, main'))?.querySelector('h1, h2, h3, legend');
  const t = heading?.textContent?.trim().replace(/\s+/g, ' ');
  return t ? `${dialog ? 'Dialog: ' : ''}${t.slice(0, 60)}` : null;
}

const here = () => window.location.pathname + window.location.search;

export function ActivityTracker({ slug, portal }: { slug?: string | null; portal?: 'owner' | 'tenant' | null }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const queue = useRef<ClientEvent[]>([]);
  const page = useRef<{ path: string; title: string } | null>(null);
  const meter = useRef(activeMeter());

  const push = (e: Omit<ClientEvent, 'at'>) => {
    if (queue.current.length >= MAX_QUEUE) return;
    queue.current.push({ at: Date.now(), path: here(), ...e });
  };

  /** One row for the time someone worked on the current page, if it was more than passing through. */
  const reportActive = () => {
    const ms = meter.current.take();
    const p = page.current;
    if (!p || ms < MIN_ACTIVE_MS) return;
    push({ kind: 'ui', name: `${ACTIVE_ROW} ${p.title.split(' · ')[0] || p.path}`, outcome: 'info', path: p.path, durationMs: ms, meta: { title: p.title } });
  };

  const flush = (beacon = false) => {
    if (!queue.current.length) return;
    const events = queue.current.splice(0, 50);
    const payload = JSON.stringify({ slug: slug ?? null, portal: portal ?? null, events });
    try {
      if (beacon && navigator.sendBeacon) navigator.sendBeacon('/api/activity', new Blob([payload], { type: 'application/json' }));
      else void fetch('/api/activity', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, keepalive: true }).catch(() => {});
    } catch {
      // Never bothers the person.
    }
    if (queue.current.length) flush(beacon);
  };

  // Pages: one event per address, and the active time on the previous one.
  useEffect(() => {
    const path = pathname + (search.size ? `?${search.toString()}` : '');
    const prev = page.current;
    if (prev && prev.path === path) return;
    if (prev) reportActive();
    // The title is set after render; read it a moment later.
    const current = { path, title: document.title };
    page.current = current;
    const t = window.setTimeout(() => {
      if (page.current !== current || document.visibilityState === 'hidden') return;
      current.title = document.title;
      push({ kind: 'page', name: `Opened ${document.title.split(' · ')[0] || path}`, outcome: 'info', path, meta: { title: document.title, from: prev?.path ?? (document.referrer ? 'outside' : null) } });
    }, 400);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, search]);

  useEffect(() => {
    const onClick = (ev: MouseEvent) => {
      const target = ev.target instanceof Element ? ev.target.closest(CLICKABLE) : null;
      if (!target || target.closest('[data-activity-ignore]')) return;
      const href = target instanceof HTMLAnchorElement ? target.getAttribute('href') : null;
      const role = target.getAttribute('role') || target.tagName.toLowerCase();
      const state = target.getAttribute('aria-checked') ?? target.getAttribute('aria-pressed') ?? target.getAttribute('aria-selected');
      const checked = target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio') ? String(target.checked) : state;
      const disabled = target.hasAttribute('disabled') || target.getAttribute('aria-disabled') === 'true';
      push({
        kind: 'click',
        name: `Clicked "${labelOf(target)}"`,
        outcome: disabled ? 'fail' : 'info',
        message: disabled ? 'The control was disabled' : null,
        meta: { role, ...(href ? { href: href.startsWith('http') ? 'external link' : href.split('?')[0] } : {}), ...(checked != null ? { state: checked } : {}), place: placeOf(target) },
      });
    };
    const onSubmit = (ev: SubmitEvent) => {
      const form = ev.target instanceof HTMLFormElement ? ev.target : null;
      if (!form || form.closest('[data-activity-ignore]')) return;
      const invalid = [...form.querySelectorAll(':invalid')].map((el) => labelOf(el)).slice(0, 10);
      push({ kind: 'click', name: `Submitted ${form.getAttribute('aria-label') || placeOf(form) || 'a form'}`, outcome: invalid.length ? 'fail' : 'info', message: invalid.length ? `Fields not valid: ${invalid.join(', ')}` : null });
    };
    const onToast = (ev: Event) => {
      const d = (ev as CustomEvent<{ kind: 'ok' | 'error' | 'info'; text: string }>).detail;
      if (!d?.text) return;
      push({ kind: 'ui', name: d.kind === 'error' ? 'Saw an error message' : d.kind === 'ok' ? 'Saw a success message' : 'Saw a message', outcome: d.kind === 'error' ? 'fail' : d.kind === 'ok' ? 'ok' : 'info', message: d.text.slice(0, 500) });
    };
    const onCrash = (ev: Event) => {
      const d = (ev as CustomEvent<{ digest?: string; message?: string }>).detail;
      push({ kind: 'client_error', name: 'Page crashed (error screen shown)', outcome: 'error', message: d?.message?.slice(0, 500) ?? null, meta: { digest: d?.digest } });
      flush();
    };
    const onError = (ev: ErrorEvent) => {
      // Scripts from other origins only say "Script error."; nothing useful.
      if (!ev.message || ev.message === 'Script error.') return;
      push({ kind: 'client_error', name: 'Browser error', outcome: 'error', message: ev.message.slice(0, 500), meta: { source: ev.filename?.split('?')[0]?.split('/').pop(), line: ev.lineno, col: ev.colno } });
    };
    const onRejection = (ev: PromiseRejectionEvent) => {
      const r = ev.reason as { message?: string; name?: string } | undefined;
      const message = r?.message ?? String(ev.reason ?? '');
      // Leaving the page mid-request aborts fetches: not a problem.
      if (!message || r?.name === 'AbortError') return;
      // Background requests of a sleeping or disconnected browser fail by themselves: not a problem.
      if ((document.visibilityState === 'hidden' || !navigator.onLine) && /failed to fetch|networkerror|load failed|network request failed/i.test(message)) return;
      push({ kind: 'client_error', name: 'Browser error (unhandled)', outcome: 'error', message: message.slice(0, 500) });
    };
    const onInput = (ev: Event) => {
      if (ev.isTrusted && document.visibilityState === 'visible') meter.current.input(Date.now());
    };
    const INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'scroll', 'touchstart'] as const;
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        reportActive();
        flush(true);
      }
    };
    const onPageHide = () => {
      reportActive();
      flush(true);
    };

    document.addEventListener('click', onClick, { capture: true });
    document.addEventListener('submit', onSubmit, { capture: true });
    window.addEventListener('rh:toast', onToast);
    window.addEventListener('rh:crash', onCrash);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    for (const e of INPUTS) document.addEventListener(e, onInput, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    const timer = window.setInterval(() => flush(), 5000);
    return () => {
      document.removeEventListener('click', onClick, { capture: true });
      document.removeEventListener('submit', onSubmit, { capture: true });
      window.removeEventListener('rh:toast', onToast);
      window.removeEventListener('rh:crash', onCrash);
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      for (const e of INPUTS) document.removeEventListener(e, onInput, { capture: true });
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      window.clearInterval(timer);
      reportActive();
      flush(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, portal]);

  return null;
}
