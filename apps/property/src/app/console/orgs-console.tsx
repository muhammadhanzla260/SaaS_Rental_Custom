'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ExternalLink, Pause, Pencil, Play, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, useTransition } from 'react';
import {
  Avatar, Button, Card, Drawer, Field, FilterChips, IconButton, Input, Kpi, Modal, Notice, PageTitle, Pill, Segmented, Select, Textarea, useToast, type Tone,
} from '@rental/ui';
import { PageBody, Topbar } from '@rental/ui/shell';
import { COUNTRIES } from '@/lib/countries';
import {
  consoleCheckSlugAction, consoleCloseOrgAction, consoleCreateOrgAction, consoleRestoreOrgAction, consoleSetStatusAction, consoleStartSupportAction, consoleUpdateOrgAction,
} from '@/server/actions/console';

type Status = 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
type Plan = 'starter' | 'growth' | 'scale';
export type PropertyConsoleOrg = {
  id: string; slug: string; name: string; status: Status; plan: string; createdAt: string; brandColor: string; timezone: string;
  country: string; closedAt: string | null; ownerName: string | null; ownerEmail: string | null; ownerPending: boolean; users: number;
};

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
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const ZONES: string[] = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['America/Chicago', 'America/New_York', 'America/Denver', 'America/Los_Angeles', 'UTC']; } })();

type Draft = { name: string; slug: string; country: string; timezone: string; plan: Plan | ''; status: 'trial' | 'active' | 'past_due' | 'suspended' | ''; ownerEmail: string };
const blank = (): Draft => ({ name: '', slug: '', country: '', timezone: 'America/Chicago', plan: '', status: '', ownerEmail: '' });

function OrgDrawer({ open, editing, onClose }: { open: boolean; editing: PropertyConsoleOrg | null; onClose: () => void }) {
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
      setD({ name: editing.name, slug: editing.slug, country: editing.country, timezone: editing.timezone, plan: (PLANS as string[]).includes(editing.plan) ? (editing.plan as Plan) : '', status: editing.status === 'closed' ? '' : editing.status, ownerEmail: editing.ownerEmail ?? '' });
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
      router.refresh();
    });

  const slugHint = slugState === 'checking' ? 'Checking…' : slugState === 'free' ? 'Available' : slugState === 'taken' ? 'Taken' : slugState === 'reserved' ? 'Reserved: pick another' : slugState === 'invalid' ? 'Use 3 to 40 lowercase letters, numbers or dashes.' : 'Lowercase letters, numbers and dashes.';

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.name}` : 'New property organization'}
      sub={editing ? 'Business details and subscription.' : 'For an owner who already signed up in the property app. They become its owner straight away.'}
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
          <Field label="Owner’s email" htmlFor="o-email" error={errors.ownerEmail} hint="The email they signed up with in the property app.">
            <Input id="o-email" type="email" autoComplete="off" value={d.ownerEmail} onChange={(e) => set('ownerEmail', e.target.value)} invalid={!!errors.ownerEmail} />
          </Field>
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

export function PropertyOrgsConsole({ orgs }: { orgs: PropertyConsoleOrg[] }) {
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
      {o.status === 'suspended' ? (
        <IconButton label={`Reactivate ${o.name}`} className="border-transparent bg-transparent" disabled={pending} onClick={() => act(() => consoleSetStatusAction(o.id, 'active'))}>
          <Play className="size-4" />
        </IconButton>
      ) : o.status !== 'closed' ? (
        <IconButton label={`Suspend ${o.name}`} className="border-transparent bg-transparent" disabled={pending} onClick={() => setSuspend(o)}>
          <Pause className="size-4" />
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
        actions={<Button icon={<Plus className="size-4" />} data-testid="console-new-org" onClick={() => setDrawer({ open: true, editing: null })}><span className="max-sm:hidden">New organization</span><span className="sm:hidden">New</span></Button>}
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
        <p className="mt-3 text-xs text-fg-2">Event rental organizations are in the events console (app.renthatch.org/console).</p>
      </PageBody>

      <OrgDrawer open={drawer.open} editing={drawer.editing} onClose={() => setDrawer({ open: false, editing: null })} />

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
        footer={<><Button variant="secondary" onClick={() => setSuspend(null)}>Cancel</Button><Button variant="danger" pending={pending} onClick={() => suspend && act(() => consoleSetStatusAction(suspend.id, 'suspended'), () => setSuspend(null))}>Suspend</Button></>}
      >
        <p className="text-sm text-fg-2">You can reactivate it at any time from this list. When it reopens, everything that was paused catches up in one run.</p>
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
            <Button variant="danger" disabled={reason.trim().length < 3} pending={pending} onClick={() => openSupport('fix')}>Open to fix</Button>
          </>
        }
      >
        <Field label="Reason" htmlFor="sup-reason" hint="For example: Mark asked me to check why a lease did not send.">
          <Textarea id="sup-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </Field>
      </Modal>
    </>
  );
}
