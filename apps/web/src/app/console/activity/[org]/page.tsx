import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ROLE_LABELS } from '@rental/core';
import type { Role } from '@rental/kernel';
import { listPlatformActivity, listPlatformOrgs, platformActivityIssues, platformActivityPeople, type ActivityRow } from '@rental/db';
import { Avatar, Card, CardHeader, FilterChips, Kpi, PageTitle, Pill, Tag, type Tone } from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import {
  dayKey, describeBrowser, describeMessage, formatDuration, KIND_FILTERS, KIND_LABEL, OUTCOME_LABEL, parseKind, parseRange, RANGES, sinceFor, successRate,
  type KindFilter, type RangeKey,
} from '@/lib/activity-text';
import { describeAudit, summarizeChanges, timeAgo } from '@/lib/audit-text';
import { fileUrl } from '@/lib/urls';
import { ACTIVE_ROW, isUnattended } from '@/lib/activity-human';
import { requirePlatformAdmin } from '@/server/context';
import { db } from '@/server/db';

export const metadata = { title: 'Organization activity' };

const PAGE = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOME_TONE: Record<string, Tone> = { ok: 'success', fail: 'warning', error: 'danger', info: 'neutral' };
const roleLabel = (r: string) => ROLE_LABELS[r as Role]?.label ?? r;

type Search = { range?: string; kind?: string; user?: string; issues?: string; q?: string; before?: string };

export default async function OrgActivityPage({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: Promise<Search> }) {
  const { user: admin } = await requirePlatformAdmin();
  const { org: orgId } = await params;
  if (!UUID.test(orgId)) notFound();
  const sp = await searchParams;
  const orgs = await listPlatformOrgs(db, admin.id);
  const org = orgs.find((o) => o.id === orgId);
  if (!org) notFound();

  const range = parseRange(sp.range);
  const kind = parseKind(sp.kind);
  const issuesOnly = sp.issues === '1';
  const q = (sp.q ?? '').trim().slice(0, 100) || null;
  const before = sp.before && !Number.isNaN(Date.parse(sp.before)) ? new Date(sp.before) : null;
  const since = sinceFor(range);

  const [people, allIssues] = await Promise.all([platformActivityPeople(db, admin.id, org.id, since), platformActivityIssues(db, admin.id, org.id, since, sp.user || null)]);
  // Rows from before the tracker stopped logging these are left out of the screen.
  const issues = allIssues.filter((i) => !isUnattended(i.name));
  const userId = sp.user && people.some((p) => p.userId === sp.user) ? sp.user : null;
  const [fetched, activeRows] = await Promise.all([
    listPlatformActivity(db, admin.id, {
      tenantId: org.id, userId, kinds: KIND_FILTERS[kind].kinds ? [...KIND_FILTERS[kind].kinds!] : null, issuesOnly, since, before, q, limit: PAGE,
    }),
    listPlatformActivity(db, admin.id, { tenantId: org.id, userId, kinds: ['ui'], since, q: ACTIVE_ROW, limit: 1000 }),
  ]);
  const rows = fetched.filter((r) => !isUnattended(r.name));
  const activeMs = activeRows.reduce((ms, r) => ms + (r.name.startsWith(`${ACTIVE_ROW} `) ? (r.durationMs ?? 0) : 0), 0);
  const person = userId ? people.find((p) => p.userId === userId) : null;

  const scope = person ? [person] : people;
  const totals = scope.reduce(
    (t, p) => ({ active: t.active + (p.events > 0 ? 1 : 0), sessions: t.sessions + p.sessions, pages: t.pages + p.pages, ok: t.ok + p.actionsOk, failed: t.failed + p.actionsFailed, errors: t.errors + p.errors }),
    { active: 0, sessions: 0, pages: 0, ok: 0, failed: 0, errors: 0 },
  );
  const rate = successRate(totals.ok, totals.failed);

  const qs = (p: Partial<Record<keyof Search, string | null>>) => {
    const next: Record<string, string | null | undefined> = { range, kind: kind === 'all' ? null : kind, user: userId, issues: issuesOnly ? '1' : null, q, ...p };
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v) s.set(k, v);
    if (next.range === '7d') s.delete('range');
    const str = s.toString();
    return `/console/activity/${org.id}${str ? `?${str}` : ''}`;
  };

  // Times in the organization's own time zone: "what they did on their Monday".
  const tz = org.timezone || 'UTC';
  const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const days: { key: string; label: string; rows: ActivityRow[] }[] = [];
  for (const r of rows) {
    const key = dayKey(r.at, tz);
    let d = days[days.length - 1];
    if (!d || d.key !== key) {
      d = { key, label: dayFmt.format(r.at), rows: [] };
      days.push(d);
    }
    d.rows.push(r);
  }
  const oldest = fetched[fetched.length - 1];

  return (
    <>
      <Topbar crumbs={[{ label: 'Platform', href: '/console' }, { label: 'Activity', href: `/console/activity?range=${range}` }, { label: org.name }]} />
      <PageBody wide>
        <PageTitle
          eyebrow={`${org.slug} · ${org.status} · times in ${tz}`}
          title={person ? `${person.name ?? person.email ?? 'Person'} in ${org.name}` : org.name}
          sub={person ? `${person.email ?? ''}${person.role ? ` · ${roleLabel(person.role)}` : person.member ? '' : ' · not a member (platform or former member)'}` : 'Everything people in this organization did, saw and ran into.'}
          actions={person ? <Link href={qs({ user: null, before: null })} className="text-sm font-semibold text-accent-text hover:underline">Show everyone</Link> : undefined}
        />

        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-7">
          <Kpi label={person ? 'Sessions' : 'People active'} value={person ? totals.sessions : `${totals.active}/${people.filter((p) => p.member).length}`} sub={person ? `Last seen ${person.lastSeen ? timeAgo(person.lastSeen) : 'never'}` : `${totals.sessions} session${totals.sessions === 1 ? '' : 's'}`} />
          <Kpi label="Active time" value={activeMs ? (formatDuration(Math.max(60_000, Math.round(activeMs / 60_000) * 60_000)) ?? '–') : '–'} sub={activeMs ? 'Mouse or keyboard in use' : 'None recorded'} />
          <Kpi label="Pages opened" value={totals.pages.toLocaleString('en-US')} />
          <Kpi label="Actions that worked" value={totals.ok.toLocaleString('en-US')} tone="success" />
          <Kpi label="Actions that failed" value={totals.failed.toLocaleString('en-US')} tone={totals.failed ? 'warning' : undefined} sub="Refused, invalid or crashed" />
          <Kpi label="Errors" value={totals.errors.toLocaleString('en-US')} tone={totals.errors ? 'danger' : undefined} sub="Server and browser" />
          <Kpi label="Success rate" value={rate == null ? '–' : `${rate}%`} tone={rate == null ? undefined : rate >= 95 ? 'success' : rate >= 80 ? 'warning' : 'danger'} sub="Of actions" />
        </div>

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0">
            <div className="mb-3 flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <FilterChips label="Time" value={range} chips={(Object.keys(RANGES) as RangeKey[]).map((r) => ({ value: r, label: r, href: qs({ range: r, before: null }) }))} />
                <FilterChips
                  label="Outcome"
                  value={issuesOnly ? 'issues' : 'all'}
                  chips={[
                    { value: 'all', label: 'Everything', href: qs({ issues: null, before: null }) },
                    { value: 'issues', label: 'Problems only', href: qs({ issues: '1', before: null }) },
                  ]}
                />
                <form action={`/console/activity/${org.id}`} className="flex min-w-[200px] flex-1 justify-end">
                  {range !== '7d' && <input type="hidden" name="range" value={range} />}
                  {kind !== 'all' && <input type="hidden" name="kind" value={kind} />}
                  {userId && <input type="hidden" name="user" value={userId} />}
                  {issuesOnly && <input type="hidden" name="issues" value="1" />}
                  <input
                    name="q"
                    defaultValue={q ?? ''}
                    placeholder="Search text, page, reference…"
                    aria-label="Search the activity"
                    className="h-9 w-full max-w-sm rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-fg placeholder:text-fg-3"
                  />
                </form>
              </div>
              <FilterChips label="Kind" value={kind} chips={(Object.keys(KIND_FILTERS) as KindFilter[]).map((k) => ({ value: k, label: KIND_FILTERS[k].label, href: qs({ kind: k === 'all' ? null : k, before: null }) }))} />
            </div>

            <Card className="overflow-clip">
              {rows.length === 0 && <p className="px-5 py-14 text-center text-sm text-fg-2">Nothing recorded for these filters.</p>}
              {days.map((d) => (
                <section key={d.key} aria-label={d.label}>
                  <h2 className="sticky top-16 z-10 border-b border-subtle bg-surface-2/95 px-4 py-2 text-xs font-bold uppercase tracking-wide text-fg-2 backdrop-blur sm:px-5">
                    {d.label} <span className="font-medium normal-case tracking-normal">· {d.rows.length} event{d.rows.length === 1 ? '' : 's'}</span>
                  </h2>
                  <ul className="divide-y divide-subtle">
                    {d.rows.map((r) => <EventRow key={`${r.source}:${r.id}`} r={r} time={timeFmt.format(r.at)} personHref={r.userId && !userId ? qs({ user: r.userId, before: null }) : null} />)}
                  </ul>
                </section>
              ))}
              {fetched.length === PAGE && oldest && (
                <div className="border-t border-subtle px-5 py-4 text-center">
                  <Link href={qs({ before: oldest.at.toISOString() })} className="text-sm font-semibold text-accent-text hover:underline">Show older events</Link>
                </div>
              )}
            </Card>
            {before && (
              <p className="mt-3 text-center text-xs text-fg-2">
                Showing events before {timeFmt.format(before)} {dayFmt.format(before)} · <Link className="font-semibold text-accent-text hover:underline" href={qs({ before: null })}>back to newest</Link>
              </p>
            )}
          </div>

          <aside className="flex min-w-0 flex-col gap-6">
            <Card className="overflow-hidden">
              <CardHeader className="px-5 pt-4" title="Problems" sub={issues.length ? 'The same problem seen many times is one line.' : 'Nothing went wrong in this window.'} />
              <ul className="mt-3 divide-y divide-subtle">
                {issues.length === 0 && <li className="px-5 pb-5 text-sm text-success-fg">Smooth: no failed actions, errors or rejected sign-ins.</li>}
                {issues.slice(0, 15).map((i, n) => (
                  <li key={n} className="px-5 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 text-sm font-semibold text-fg">{i.name}</p>
                      <Pill tone={i.outcome === 'error' ? 'danger' : 'warning'}>{i.hits}×</Pill>
                    </div>
                    {i.message && <p className="mt-0.5 break-words text-[13px] text-fg-2">{i.message}</p>}
                    <p className="mt-1 text-xs text-fg-3">
                      {KIND_LABEL[i.kind] ?? i.kind} · {i.people} {i.people === 1 ? 'person' : 'people'} · last {timeAgo(i.lastAt)}
                      {i.lastReference && <> · <Link className="mono hover:underline" href={qs({ q: i.lastReference, before: null, issues: null, kind: null })}>{i.lastReference}</Link></>}
                    </p>
                  </li>
                ))}
              </ul>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader className="px-5 pt-4" title="People" sub="Click a person to see only what they did." />
              <ul className="mt-3 divide-y divide-subtle">
                {people.length === 0 && <li className="px-5 pb-5 text-sm text-fg-2">No members yet.</li>}
                {people.map((p) => {
                  const on = p.userId === userId;
                  return (
                    <li key={p.userId}>
                      <Link href={qs({ user: on ? null : p.userId, before: null })} aria-current={on ? 'true' : undefined} className={`flex items-center gap-3 px-5 py-3 hover:bg-surface-2 ${on ? 'bg-accent-soft' : ''}`}>
                        <Avatar name={p.name ?? p.email ?? '?'} size={32} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-fg">
                            {p.name ?? p.email ?? p.userId} {!p.member && <span className="text-xs font-medium text-fg-3">(not a member)</span>}
                          </p>
                          <p className="truncate text-xs text-fg-2">{p.role ? roleLabel(p.role) : 'Platform'} · {p.lastSeen ? `seen ${timeAgo(p.lastSeen)}` : 'not seen in this window'}</p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-fg-2">
                          <span className="tnum">{p.pages} pages · {p.actionsOk} ok</span>
                          {p.actionsFailed + p.errors > 0 && <span className="tnum font-semibold text-warning-fg">{p.actionsFailed} failed · {p.errors} errors</span>}
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </aside>
        </div>
      </PageBody>
    </>
  );
}

function EventRow({ r, time, personHref }: { r: ActivityRow; time: string; personHref: string | null }) {
  const changes = r.kind === 'change' ? summarizeChanges((r.meta as { changes?: unknown } | null)?.changes, 8) : [];
  const title = r.kind === 'change' ? describeAudit(r.name) : r.kind === 'message' ? describeMessage(r.name) : r.name;
  const who = r.kind === 'message' ? 'System' : r.userName ?? r.userEmail ?? (r.kind === 'change' && (r.meta as { actor?: string } | null)?.actor === 'system' ? 'System' : r.userId ? 'Unknown person' : 'Someone signed out');
  const duration = formatDuration(r.durationMs);
  const browser = describeBrowser(r.userAgent);
  const fields = (r.meta as { fields?: Record<string, string> } | null)?.fields;
  const tint = r.outcome === 'error' ? 'bg-danger-bg/40' : r.outcome === 'fail' ? 'bg-warning-bg/40' : '';
  return (
    <li className={tint}>
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-col gap-1 px-4 py-2.5 hover:bg-surface-2 sm:flex-row sm:items-start sm:gap-3 sm:px-5 [&::-webkit-details-marker]:hidden">
          <time className="mono w-[84px] shrink-0 pt-0.5 text-xs text-fg-2" dateTime={r.at.toISOString()}>{time}</time>
          <div className="flex shrink-0 items-center gap-1.5 sm:w-[184px]">
            <Pill tone={OUTCOME_TONE[r.outcome] ?? 'neutral'}>{OUTCOME_LABEL[r.outcome] ?? r.outcome}</Pill>
            <Tag className="whitespace-nowrap">{KIND_LABEL[r.kind] ?? r.kind}</Tag>
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm text-fg">
              <span className="font-semibold">{who}</span> <span className="break-words">{title}</span>
              {duration && r.kind !== 'page' && <span className="ms-1.5 text-xs text-fg-3">· {duration}</span>}
              {duration && r.kind === 'page' && <span className="ms-1.5 text-xs text-fg-3">· tab open {duration}</span>}
            </p>
            {r.message && <p className={`break-words text-[13px] ${r.outcome === 'error' ? 'text-danger-fg' : r.outcome === 'fail' ? 'text-warning-fg' : 'text-fg-2'}`}>{r.message}</p>}
            {fields && <p className="text-xs text-warning-fg">Fields: {Object.entries(fields).map(([k, v]) => `${k} (${v})`).join(', ')}</p>}
            {changes.length > 0 && <p className="break-words text-xs text-fg-2">{changes.join(' · ')}</p>}
            {r.path && <p className="mono truncate text-xs text-fg-3">{r.path}</p>}
          </div>
          <span className="hidden text-xs text-fg-3 group-open:rotate-180 sm:block" aria-hidden="true">▾</span>
        </summary>
        <dl className="grid gap-x-6 gap-y-1 border-t border-subtle bg-surface-2/60 px-4 py-3 text-xs sm:grid-cols-[140px_1fr] sm:px-5">
          <dt className="text-fg-3">When (UTC)</dt><dd className="mono text-fg">{r.at.toISOString()}</dd>
          {personHref && <><dt className="text-fg-3">Person</dt><dd><Link href={personHref} className="font-semibold text-accent-text hover:underline">Only show {who}</Link>{r.userEmail ? ` · ${r.userEmail}` : ''}</dd></>}
          {r.reference && <><dt className="text-fg-3">Error reference</dt><dd className="mono text-fg">{r.reference}</dd></>}
          {r.requestId && <><dt className="text-fg-3">Request id</dt><dd className="mono break-all text-fg">{r.requestId}</dd></>}
          {browser && <><dt className="text-fg-3">Browser</dt><dd className="text-fg">{browser}</dd></>}
          {r.ip && <><dt className="text-fg-3">IP address</dt><dd className="mono text-fg">{r.ip}</dd></>}
          <dt className="text-fg-3">Source</dt><dd className="text-fg">{r.source === 'audit' ? 'Data change log' : r.source === 'messages' ? 'Email & text delivery' : 'Activity log'}</dd>
          {r.meta && Object.keys(r.meta).length > 0 && (
            <><dt className="text-fg-3">Details</dt><dd><pre className="mono max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface p-2 text-[11px] text-fg">{JSON.stringify(r.meta, null, 2)}</pre></dd></>
          )}
        </dl>
      </details>
    </li>
  );
}
