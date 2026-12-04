/**
 * Words for the platform activity log screens (console). Pure functions, unit-tested.
 */

export const RANGES = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 } as const;
export type RangeKey = keyof typeof RANGES;

export function parseRange(v: string | undefined): RangeKey {
  return v && v in RANGES ? (v as RangeKey) : '7d';
}

export function sinceFor(range: RangeKey, now = Date.now()): Date {
  return new Date(now - RANGES[range] * 86_400_000);
}

/** Filter chips -> kinds passed to the database (null = everything). */
export const KIND_FILTERS = {
  all: { label: 'Everything', kinds: null },
  pages: { label: 'Pages', kinds: ['page'] },
  clicks: { label: 'Clicks', kinds: ['click'] },
  actions: { label: 'Actions', kinds: ['action'] },
  shown: { label: 'Messages shown', kinds: ['ui'] },
  auth: { label: 'Sign-in', kinds: ['auth'] },
  errors: { label: 'Errors', kinds: ['error', 'client_error'] },
  changes: { label: 'Data changes', kinds: ['change'] },
  messages: { label: 'Emails & texts', kinds: ['message'] },
} as const satisfies Record<string, { label: string; kinds: readonly string[] | null }>;
export type KindFilter = keyof typeof KIND_FILTERS;

export function parseKind(v: string | undefined): KindFilter {
  return v && v in KIND_FILTERS ? (v as KindFilter) : 'all';
}

export const KIND_LABEL: Record<string, string> = {
  page: 'Page', click: 'Click', action: 'Action', ui: 'Shown', auth: 'Sign-in', error: 'Server error', client_error: 'Browser error',
  system: 'System', change: 'Change', message: 'Email/text',
};

export const OUTCOME_LABEL: Record<string, string> = { ok: 'OK', fail: 'Failed', error: 'Error', info: 'Info' };

/** 850 -> "850 ms", 4200 -> "4.2 s", 125000 -> "2 min 5 s", 7200000 -> "2 h". */
export function formatDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  if (ms < 3_600_000) {
    const m = Math.floor(ms / 60_000);
    const s = Math.round((ms % 60_000) / 1000);
    return s ? `${m} min ${s} s` : `${m} min`;
  }
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "Chrome 131 on Windows" from a user agent; null when unknown. */
export function describeBrowser(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : null;
  const m =
    ua.match(/Edg\/(\d+)/) ? ['Edge', ua.match(/Edg\/(\d+)/)![1]] :
    ua.match(/OPR\/(\d+)/) ? ['Opera', ua.match(/OPR\/(\d+)/)![1]] :
    ua.match(/(?:Chrome|CriOS)\/(\d+)/) ? ['Chrome', ua.match(/(?:Chrome|CriOS)\/(\d+)/)![1]] :
    ua.match(/(?:Firefox|FxiOS)\/(\d+)/) ? ['Firefox', ua.match(/(?:Firefox|FxiOS)\/(\d+)/)![1]] :
    ua.match(/Version\/(\d+).*Safari/) ? ['Safari', ua.match(/Version\/(\d+).*Safari/)![1]] : null;
  if (!m && !os) return null;
  return [m ? `${m[0]} ${m[1]}` : 'Browser', os ? `on ${os}` : ''].filter(Boolean).join(' ');
}

/** "email day_before" -> "Email · day before". */
export function describeMessage(name: string): string {
  const [channel, ...rest] = name.split(' ');
  const type = rest.join(' ').replace(/_/g, ' ');
  const ch = channel === 'sms' ? 'Text' : channel === 'email' ? 'Email' : channel ? channel.charAt(0).toUpperCase() + channel.slice(1) : 'Message';
  return type ? `${ch} · ${type}` : ch;
}

/** The date key (YYYY-MM-DD) of an instant in a time zone, for grouping a timeline by day. */
export function dayKey(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** Share of actions that worked, as a whole percent; null when there were none. */
export function successRate(ok: number, failed: number): number | null {
  const total = ok + failed;
  return total ? Math.round((ok / total) * 100) : null;
}
