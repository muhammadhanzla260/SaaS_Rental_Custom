'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Ban, Check, Copy, Download, ExternalLink, Mail, Pencil, Play, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, useTransition } from 'react';
import {
  Avatar, Button, Card, Drawer, Progress, Field, FilterChips, IconButton, Input, Kpi, Modal, Notice, PageTitle, Pill, Segmented, Select, Textarea, useToast, type Tone,
} from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import { COUNTRIES } from '@/lib/countries';
import {
  consoleCheckSlugAction, consoleCloseOrgAction, consoleCreateOrgAction, consoleResendOwnerInviteAction, consoleRestoreOrgAction, consoleSetStatusAction, consoleStartSupportAction, consoleUpdateOrgAction,
} from '@/server/actions/console';

type Status = 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
type Plan = 'starter' | 'growth' | 'scale';
export type PropertyConsoleOrg = {
  id: string; slug: string; name: string; status: Status; plan: string; createdAt: string; brandColor: string; timezone: string;
  country: string; closedAt: string | null; ownerName: string | null; ownerEmail: string | null; ownerPending: boolean; users: number;
  /** Setup guide steps done (0 to 8), or null when not worked out (closed, or past the first 200). */
  setup: number | null;
};
export const SETUP_STEPS = 8;

const STATUS: Record<Status, { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'success' },
  trial: { label: 'Trial', tone: 'info' },
  past_due: { label: 'Past due', tone: 'warning' },
  suspended: { label: 'Suspended', tone: 'danger' },
  closed: { label: 'Closed', tone: 'neutral' },
};
const PLANS: Plan[] = ['starter', 'growth', 'scale'];
const PLAN_LABEL: Record<string, string> = { starter: 'Starter', growth: 'Growth', scale: 'Scale' };
const monthYear = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const ZONES: string[] = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['America/Chicago', 'America/New_York', 'America/Denver', 'America/Los_Angeles', 'UTC']; } })();

type Draft = { name: string; slug: string; country: string; timezone: string; plan: Plan | ''; status: 'trial' | 'active' | 'past_due' | 'suspended' | ''; ownerEmail: string; ownerName: string };
const blank = (): Draft => ({ name: '', slug: '', country: '', timezone: 'America/Chicago', plan: '', status: '', ownerEmail: '', ownerName: '' });

/** After create or resend: inviteUrl is null when the owner already had a login and was added straight away. */
type CreatedInfo = { name: string; email: string; inviteUrl: string | null; emailed: boolean };

function OrgDrawer({ open, editing, onClose, onInvited }: { open: boolean; editing: PropertyConsoleOrg | null; onClose: () => void; onInvited: (c: CreatedInfo) => void }) {
  const router = useRouter();
  const toast = useToast();
  const [d, setD] = useState<Draft>(blank);
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugState, setSlugState] = useState<'idle' | 'checking' | 'free' | 'taken' | 'reserved' | 'invalid'>('idle');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setFormError(null);
    if (editing) {
      setD({ name: editing.name, slug: editing.slug, country: editing.country, timezone: editing.timezone, plan: (PLANS as string[]).includes(editing.plan) ? (editing.plan as Plan) : '', status: editing.status === 'closed' ? '' : editing.status, ownerEmail: editing.ownerEmail ?? '', ownerName: editing.ownerName ?? '' });
      setSlugTouched(true);
    } else {
      setD(blank());
      setSlugTouched(false);
    }
  }, [open, editing]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  useEffect(() => { if (!slugTouched) set('slug', slugify(d.name)); }, [d.name, slugTouched]);
  useEffect(() => {
    if (!d.slug || d.slug === editing?.slug) return setSlugState('idle');
    setSlugState('checking');
    const t = setTimeout(async () => {
      const r = await consoleCheckSlugAction(d.slug);
      setSlugState(!r.ok ? 'invalid' : r.data?.available ? 'free' : r.data?.reserved ? 'reserved' : 'taken');
    }, 300);
    return () => clearTimeout(t);
  }, [d.slug, editing?.slug]);

  const save = () =>
    start(async () => {
      setFormError(null);
      if (slugState === 'taken') { setErrors({ slug: 'That workspace URL is already taken.' }); return; }
      if (slugState === 'reserved') { setErrors({ slug: 'That address is reserved. Pick another.' }); return; }
      const r = editing
        ? await consoleUpdateOrgAction(editing.id, { name: d.name, slug: d.slug, timezone: d.timezone, plan: d.plan, status: d.status })
        : await consoleCreateOrgAction(d);
      if (!r.ok) { setErrors(r.fieldErrors ?? {}); setFormError(r.error); return; }
      toast(r.message ?? 'Saved.');
      onClose();
      const c = !editing && r.data && 'invited' in r.data ? r.data : null;
      if (c) onInvited({ name: d.name, email: d.ownerEmail, inviteUrl: c.invited ? c.inviteUrl : null, emailed: c.emailed });
      router.refresh();
    });

  const slugHint = slugState === 'checking' ? 'Checking…' : slugState === 'free' ? 'Available' : slugState === 'taken' ? 'Taken' : slugState === 'reserved' ? 'Reserved: pick another' : slugState === 'invalid' ? 'Use 3 to 40 lowercase letters, numbers or dashes.' : 'Lowercase letters, numbers and dashes.';

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.name}` : 'New property organization'}
      sub={editing ? 'Business details and subscription.' : 'If the owner already has a login in the property app they are added straight away. If not, they get an invitation link to choose a password.'}
      width={520}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} pending={pending}>{editing ? 'Save changes' : 'Create organization'}</Button></>}
    >
      <div className="flex flex-col gap-6" data-testid="console-org-form">
        {formError && <Notice kind="danger">{formError}</Notice>}
        <Field label="Business name" htmlFor="o-name" error={errors.name}>
          <Input id="o-name" value={d.name} onChange={(e) => set('name', e.target.value)} invalid={!!errors.name} placeholder="Lakeside Property Management" />
        </Field>
        <Field label="Workspace address" htmlFor="o-slug" error={errors.slug} hint={slugHint}>
          <Input id="o-slug" mono value={d.slug} invalid={!!errors.slug || slugState === 'taken' || slugState === 'reserved'} onChange={(e) => { setSlugTouched(true); set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '')); }} />
        </Field>
        {editing && d.slug !== editing.slug && (
          <Notice kind="warning">
            Changing the address breaks links people already have: bookmarks, owner and tenant portal links, and the public listings page. Signing and payment links keep working. Tell the business before you save.
          </Notice>
        )}
        {!editing && (
          <Field label="Country" htmlFor="o-country" error={errors.country} hint="Decides the currency and number formats.">
            <Select id="o-country" value={d.country} onChange={(e) => set('country', e.target.value)}>
              <option value="" disabled>Choose one</option>
              {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Time zone" htmlFor="o-tz" error={errors.timezone}>
          <Select id="o-tz" value={d.timezone} onChange={(e) => set('timezone', e.target.value)}>
            {ZONES.map((z) => <option key={z} value={z}>{z}</option>)}
          </Select>
        </Field>
        {!editing && (
          <>
            <Field label="Owner’s full name" htmlFor="o-owner" error={errors.ownerName}>
              <Input id="o-owner" autoComplete="off" value={d.ownerName} onChange={(e) => set('ownerName', e.target.value)} invalid={!!errors.ownerName} />
            </Field>
            <Field label="Owner’s email" htmlFor="o-email" error={errors.ownerEmail} hint="If they already signed up with this email, they use their login. If not, the invitation goes here.">
              <Input id="o-email" type="email" autoComplete="off" value={d.ownerEmail} onChange={(e) => set('ownerEmail', e.target.value)} invalid={!!errors.ownerEmail} />
            </Field>
          </>
        )}
        <Field label="Plan" error={errors.plan}>
          <Segmented label="Plan" fill value={d.plan} onChange={(v) => set('plan', v as Plan)} options={PLANS.map((p) => ({ value: p, label: PLAN_LABEL[p]! }))} />
        </Field>
        <Field label="Status" htmlFor="o-status" error={errors.status}>
          <Select id="o-status" value={d.status} onChange={(e) => set('status', e.target.value as Draft['status'])}>
            <option value="" disabled>Choose one</option>
            <option value="trial">Trial</option>
            <option value="active">Active</option>
            <option value="past_due">Past due</option>
            {editing && <option value="suspended">Suspended</option>}
          </Select>
        </Field>
      </div>
    </Drawer>
  );
}

export function PropertyOrgsConsole({ orgs, eventsConsole }: { orgs: PropertyConsoleOrg[]; eventsConsole: string }) {
  const router = useRouter();
  const toast = useToast();
  const [filter, setFilter] = useState<'all' | Status>('all');
  const [q, setQ] = useState('');
  const [drawer, setDrawer] = useState<{ open: boolean; editing: PropertyConsoleOrg | null }>({ open: false, editing: null });
  const [del, setDel] = useState<PropertyConsoleOrg | null>(null);
  const [typed, setTyped] = useState('');
  const [support, setSupport] = useState<PropertyConsoleOrg | null>(null);
  const [suspend, setSuspend] = useState<PropertyConsoleOrg | null>(null);
  const [reason, setReason] = useState('');
  const [created, setCreated] = useState<CreatedInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [suspendTyped, setSuspendTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: orgs.length };
    for (const o of orgs) c[o.status] = (c[o.status] ?? 0) + 1;
    return c;
  }, [orgs]);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return orgs.filter((o) => (filter === 'all' || o.status === filter) && (!t || [o.name, o.slug, o.ownerName, o.ownerEmail].some((x) => x?.toLowerCase().includes(t))));
  }, [orgs, filter, q]);

  const act = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) { setError(r.error ?? 'Something went wrong.'); toast(r.error, 'error'); return; }
      if (r.message) toast(r.message);
      after?.();
      router.refresh();
    });

  const openSupport = (mode: 'view' | 'fix') =>
    support && start(async () => {
      const r = await consoleStartSupportAction(support.slug, reason, mode);
      if (!r.ok) { toast(r.error, 'error'); return; }
      router.push(r.data!.href);
    });

  const exportCsv = () => {
    const cell = (v: string | number | null) => {
      const t = v === null ? '' : String(v);
      const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; // no spreadsheet formulas from names
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const head = ['Name', 'Address', 'Status', 'Plan', 'Owner', 'Owner email', 'Owner invited', 'People', 'Setup steps done', 'Country', 'Time zone', 'Created', 'Closed'];
    const body = rows.map((o) => [o.name, o.slug, STATUS[o.status].label, PLAN_LABEL[o.plan] ?? o.plan, o.ownerName, o.ownerEmail, o.ownerPending ? 'yes' : 'no', o.users, o.setup === null ? '' : `${o.setup} of ${SETUP_STEPS}`, o.country, o.timezone, o.createdAt.slice(0, 10), o.closedAt?.slice(0, 10) ?? null]);
    const csv = [head, ...body].map((r) => r.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `property-organizations-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const actions = (o: PropertyConsoleOrg) => (
    <div className="flex items-center gap-1">
      {o.status !== 'closed' && (
        <IconButton label={`Open ${o.name} for support`} className="border-transparent bg-transparent" onClick={() => { setReason(''); setSupport(o); }}>
          <ExternalLink className="size-4" />
        </IconButton>
      )}
      {o.status !== 'closed' && (
        <IconButton label={`Edit ${o.name}`} className="border-transparent bg-transparent" onClick={() => setDrawer({ open: true, editing: o })}>
          <Pencil className="size-4" />
        </IconButton>
      )}
      {o.ownerPending && o.users === 0 && o.status !== 'closed' && (
        <IconButton label={`Send ${o.name}'s owner link again`} className="border-transparent bg-transparent" disabled={pending} onClick={() => start(async () => {
          const r = await consoleResendOwnerInviteAction(o.id);
          if (!r.ok) { toast(r.error, 'error'); return; }
          toast(r.message);
          setCopied(false);
          setCreated({ name: o.name, email: o.ownerEmail ?? 'the owner', inviteUrl: r.data!.inviteUrl, emailed: r.data!.emailed });
          router.refresh();
        })}>
          <Mail className="size-4" />
        </IconButton>
      )}
      {o.status === 'suspended' ? (
        <IconButton label={`Reactivate ${o.name}`} className="border-transparent bg-transparent" disabled={pending} onClick={() => act(() => consoleSetStatusAction(o.id, 'active'))}>
          <Play className="size-4" />
        </IconButton>
      ) : o.status !== 'closed' ? (
        <IconButton label={`Suspend ${o.name}`} className="border-transparent bg-transparent" disabled={pending} onClick={() => { setSuspendTyped(''); setSuspend(o); }}>
          <Ban className="size-4" />
        </IconButton>
      ) : null}
      {o.status === 'closed' ? (
        <IconButton label={`Restore ${o.name}`} className="border-transparent bg-transparent" disabled={pending} onClick={() => act(() => consoleRestoreOrgAction(o.id))}>
          <RotateCcw className="size-4" />
        </IconButton>
      ) : (
        <IconButton label={`Close ${o.name}`} className="border-transparent bg-transparent hover:border-danger/30 hover:bg-danger-bg hover:text-danger" onClick={() => { setTyped(''); setDel(o); }}>
          <Trash2 className="size-4" />
        </IconButton>
      )}
    </div>
  );

  return (
    <>
      <Topbar
        crumbs={[{ label: 'Property console', href: '/console' }, { label: 'Organizations' }]}
        actions={<><Button variant="secondary" icon={<Download className="size-4" />} onClick={exportCsv} className="max-sm:hidden" data-testid="console-export">{rows.length === orgs.length ? 'Export CSV' : `Export ${rows.length} shown`}</Button><Button icon={<Plus className="size-4" />} data-testid="console-new-org" onClick={() => setDrawer({ open: true, editing: null })}><span className="max-sm:hidden">New organization</span><span className="sm:hidden">New</span></Button></>}
      />
      <PageBody wide>
        <PageTitle title="Organizations" sub="Every property management business on Rent Hatch Property. Open one for support, edit, suspend or close it, or read what its people did." />
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <Kpi label="Organizations" value={orgs.length} sub="In the property app" />
          <Kpi label="Active" value={counts.active ?? 0} tone="success" />
          <Kpi label="On trial" value={counts.trial ?? 0} tone="info" />
          <Kpi label="Needs attention" value={(counts.past_due ?? 0) + (counts.suspended ?? 0)} tone="warning" sub="Past due or suspended" />
        </div>
        {error && <Notice kind="danger" className="mb-4">{error}</Notice>}
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 sm:p-4">
            <FilterChips
              label="Filter by status"
              variant="segmented"
              value={filter}
              onChange={setFilter}
              chips={(['all', 'active', 'trial', 'past_due', 'suspended', 'closed'] as const).map((s) => ({ value: s, label: s === 'all' ? 'All' : STATUS[s].label, count: counts[s] ?? 0 }))}
            />
            <label className="relative w-full sm:w-72">
              <span className="sr-only">Search organizations</span>
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-2" aria-hidden="true" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, address or owner" className="ps-9" />
            </label>
          </div>
          <ul className="divide-y divide-subtle border-t border-subtle" data-testid="console-orgs">
            {rows.length === 0 && <li className="px-5 py-12 text-center text-sm text-fg-2">{orgs.length ? 'No organizations match. Try another status or search.' : 'No property organizations yet.'}</li>}
            {rows.map((o) => (
              <li key={o.id} className="flex flex-col gap-3 px-4 py-3.5 md:flex-row md:items-center md:gap-4 md:px-5" data-testid={`console-org-${o.slug}`}>
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar name={o.name} color={o.brandColor} round={false} size={38} />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-fg">{o.name}</p>
                    <p className="truncate text-xs text-fg-2">
                      <span className="mono">{o.slug}</span> · {o.ownerName ?? o.ownerEmail ?? 'no owner yet'}{o.ownerPending ? ' (invited)' : ''} · {o.users} {o.users === 1 ? 'person' : 'people'} · {PLAN_LABEL[o.plan] ?? o.plan} · since {monthYear(o.createdAt)}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm md:justify-end">
                  {o.setup !== null && (
                    <div className="flex w-40 flex-col gap-1" title="Steps done in the setup guide">
                      <span className="text-xs text-fg-2">{o.setup === SETUP_STEPS ? 'Setup done' : `Setup: ${o.setup} of ${SETUP_STEPS} steps`}</span>
                      <Progress value={Math.round((o.setup / SETUP_STEPS) * 100)} tone={o.setup === SETUP_STEPS ? 'success' : 'accent'} label={o.setup === SETUP_STEPS ? 'Set up' : `Setup ${o.setup} of ${SETUP_STEPS}`} />
                    </div>
                  )}
                  <Pill tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Pill>
                  <Link href={`/console/activity/${o.id}`} className="font-semibold text-accent-text hover:underline">Activity</Link>
                  <Link href={`/console/audit?org=${o.id}`} className="font-semibold text-accent-text hover:underline">Audit log</Link>
                  {actions(o)}
                </div>
              </li>
            ))}
          </ul>
          <div className="border-t border-subtle px-4 py-3 text-[13px] text-fg-2">Showing {rows.length} of {orgs.length}</div>
        </Card>
        <p className="mt-3 text-xs text-fg-2">
          Event rental organizations are in the events console (app.renthatch.org/console). Website plans and prices, including property management, are set in{' '}
          <a href={`${eventsConsole}/pricing`} className="font-semibold text-accent-text hover:underline" target="_blank" rel="noreferrer">Plans &amp; pricing</a> there.
        </p>
      </PageBody>

      <OrgDrawer open={drawer.open} editing={drawer.editing} onClose={() => setDrawer({ open: false, editing: null })} onInvited={(c) => { setCopied(false); setCreated(c); }} />

      <Modal
        open={!!created}
        onClose={() => {
          // The link is shown only here: do not lose it by accident (QA DR-PC-01).
          if (created?.inviteUrl && !copied && !window.confirm('Close without copying the owner link? You can send a new link later with the envelope button on the list.')) return;
          setCreated(null);
        }}
        title={`${created?.name ?? ''} is ready`}
        sub={!created?.inviteUrl
          ? created?.emailed
            ? `${created.email} already had a login, so they are the owner now. We emailed them to say it is in their account.`
            : `${created?.email ?? 'The owner'} already had a login, so they are the owner now. The email to tell them did not go out: let them know they can sign in and open it.`
          : created.emailed
            ? `We emailed the owner invitation to ${created.email}. You can also send them this link yourself, for example by WhatsApp.`
            : `The email did not go out. Send ${created.email} this link yourself, for example by WhatsApp or text.`}
        footer={<Button onClick={() => setCreated(null)}>Done</Button>}
      >
        {created?.inviteUrl ? (
          <div className="flex flex-col gap-2" data-testid="console-invite">
            <Input readOnly mono value={created.inviteUrl} aria-label="Owner invitation link" onFocus={(e) => e.target.select()} />
            <Button
              variant="secondary"
              icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              onClick={async () => { try { await navigator.clipboard.writeText(created.inviteUrl!); setCopied(true); } catch { toast('Copy did not work. Select the link and copy it.', 'error'); } }}
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            <p className="text-xs text-fg-2">The link works once and expires in 7 days. It opens the workspace as its owner, so send it only to them. Lost it? Use the envelope button on the list to make a new one.</p>
          </div>
        ) : (
          <p className="text-sm text-fg-2" data-testid="console-owner-added">Nothing else to do.</p>
        )}
      </Modal>

      <Modal
        open={!!del}
        onClose={() => setDel(null)}
        title={`Close ${del?.name ?? ''}?`}
        sub="Its team loses access now. Nothing is deleted: trust-account and lease records are kept, and you can restore it at any time."
        footer={<><Button variant="secondary" onClick={() => setDel(null)}>Keep it open</Button><Button variant="danger" disabled={typed !== del?.slug} pending={pending} onClick={() => del && act(() => consoleCloseOrgAction(del.id, typed), () => setDel(null))}>Close organization</Button></>}
      >
        <Field label={<>Type <span className="mono text-danger">{del?.slug}</span> to confirm</>} htmlFor="del-slug">
          <Input id="del-slug" mono autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </Field>
      </Modal>

      <Modal
        open={!!suspend}
        onClose={() => setSuspend(null)}
        title={`Suspend ${suspend?.name ?? ''}?`}
        sub="Its team can still sign in and look, but can change nothing, and its background jobs (rent, autopay, late fees, repairs, bank and Stripe checks) stop until you reactivate it. Its tenants and owners can still pay and sign through their links and portals."
        footer={<><Button variant="secondary" onClick={() => setSuspend(null)}>Cancel</Button><Button variant="danger" disabled={suspendTyped !== suspend?.slug} pending={pending} onClick={() => suspend && act(() => consoleSetStatusAction(suspend.id, 'suspended'), () => setSuspend(null))}>Suspend</Button></>}
      >
        <p className="mb-4 text-sm text-fg-2">You can reactivate it at any time from this list. When it reopens, everything that was paused catches up in one run.</p>
        <Field label={<>Type <span className="mono text-danger">{suspend?.slug}</span> to confirm</>} htmlFor="sus-slug">
          <Input id="sus-slug" mono autoComplete="off" value={suspendTyped} onChange={(e) => setSuspendTyped(e.target.value)} />
        </Field>
      </Modal>

      <Modal
        open={!!support}
        onClose={() => setSupport(null)}
        title={`Open ${support?.name ?? ''} for support`}
        sub="Read-only lets you look around. Open to fix lets you work as an Admin of this workspace, and your changes are real. Either way a red banner shows, and the session, its reason and every change are written to its audit log as Platform support."
        footer={
          <>
            <Button variant="secondary" onClick={() => setSupport(null)}>Cancel</Button>
            <Button variant="secondary" disabled={reason.trim().length < 3} pending={pending} onClick={() => openSupport('view')}>Open read-only</Button>
            <Button variant="danger" disabled={reason.trim().length < 10} pending={pending} onClick={() => openSupport('fix')}>Open to fix</Button>
          </>
        }
      >
        <Field label="Reason" htmlFor="sup-reason" hint="Read-only needs a few words. Open to fix needs at least 10 characters, for example: the owner asked me to check why a lease did not send.">
          <Textarea id="sup-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </Field>
      </Modal>
    </>
  );
}
