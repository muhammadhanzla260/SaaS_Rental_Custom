'use client';

import { Check, Copy, Minus, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, useTransition } from 'react';
import type { Role } from '@rental/kernel';
import { isPropertyRole, PROPERTY_INVITABLE_ROLES, PROPERTY_PERMISSION_MATRIX, PROPERTY_ROLE_LABELS, PROPERTY_ROLE_TONE, PROPERTY_ROLES, type PropertyRole } from '@rental/property';
import { Avatar, Button, Card, CardHeader, cx, Drawer, Field, Input, Notice, PageTitle, Pill, Select, useToast } from '@rental/ui';
import { inviteTeamAction, resendTeamInviteAction, revokeTeamInviteAction, updateTeamMemberAction } from '@/server/actions/team';

type Member = { id: string; userId: string; name: string; email: string; image: string | null; role: Role; status: 'active' | 'disabled' };
type Invite = { id: string; name: string | null; email: string; role: Role; expiresAt: string };
type Result = { ok: boolean; message?: string; error?: string; fieldErrors?: Record<string, string>; data?: { link: string | null; delivered: boolean } };

const label = (r: Role) => (isPropertyRole(r) ? PROPERTY_ROLE_LABELS[r].label : r);
function RoleChip({ role }: { role: Role }) {
  return <Pill tone={isPropertyRole(role) ? PROPERTY_ROLE_TONE[role] : 'neutral'} dot={false} className="rounded-lg">{label(role)}</Pill>;
}
const firstError = (r: Result) => Object.values(r.fieldErrors ?? {})[0] || r.error || 'Check the values and try again.';

/** The link to copy when platform email is not set up. */
function LinkBox({ url, email }: { url: string; email: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-3" data-testid="team-invite-link">
      <Notice kind="info">The email did not go out (email is not set up, or sending failed), so copy this link and send it to {email}. It works once and expires in 7 days.</Notice>
      <div className="flex gap-2">
        <Input readOnly mono value={url} aria-label="Invite link" onFocus={(e) => e.target.select()} />
        <Button variant="secondary" icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />} onClick={async () => { await navigator.clipboard.writeText(url).catch(() => {}); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
    </div>
  );
}

function InviteDrawer({ open, onClose, slug }: { open: boolean; onClose: () => void; slug: string }) {
  const router = useRouter();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  // A role is chosen on purpose: no default (critical choice).
  const [role, setRole] = useState<PropertyRole | ''>('');
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => { if (open) { setEmail(''); setName(''); setRole(''); setError(null); setLink(null); } }, [open]);

  const send = () => {
    if (pending) return;
    if (!role) { setError('Choose a role.'); return; }
    setError(null);
    start(async () => {
      const r: Result = await inviteTeamAction(slug, { email, name: name || undefined, role });
      if (!r.ok) { setError(firstError(r)); return; }
      toast(r.message ?? 'Invitation created.');
      router.refresh();
      if (r.data && !r.data.delivered && r.data.link) setLink(r.data.link);
      else onClose();
    });
  };

  return (
    <Drawer open={open} onClose={onClose} title="Invite people" sub="They get an email with a link to join this workspace."
      footer={link ? <Button onClick={onClose}>Done</Button> : (
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={send} pending={pending} data-testid="team-invite-send">Send invite</Button>
        </>
      )}>
      {link ? <LinkBox url={link} email={email} /> : (
        <form className="flex flex-col gap-5" data-testid="team-invite-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
          {error && <Notice kind="danger">{error}</Notice>}
          <Field label="Email" htmlFor="tm-email">
            <Input id="tm-email" name="email" type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Name" htmlFor="tm-name" optional>
            <Input id="tm-name" name="name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Role" htmlFor="tm-role" hint={role ? PROPERTY_ROLE_LABELS[role].description : 'What they can do in this workspace.'}>
            <Select id="tm-role" name="role" value={role} required onChange={(e) => setRole(e.target.value as PropertyRole)}>
              <option value="" disabled>Choose a role</option>
              {PROPERTY_INVITABLE_ROLES.map((r) => <option key={r} value={r}>{PROPERTY_ROLE_LABELS[r].label}</option>)}
            </Select>
          </Field>
          <button type="submit" hidden />
        </form>
      )}
    </Drawer>
  );
}

function EditDrawer({ member, onClose, slug, me }: { member: Member | null; onClose: () => void; slug: string; me: { userId: string; role: Role } }) {
  const router = useRouter();
  const toast = useToast();
  const [role, setRole] = useState<Role>('viewer');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => { if (member) { setRole(member.role); setError(null); } }, [member]);
  if (!member) return <Drawer open={false} onClose={onClose} title="">{null}</Drawer>;
  const self = member.userId === me.userId;
  // Only an owner may make or unmake owners; an owner cannot step down from here (someone else changes them).
  const options = PROPERTY_ROLES.filter((r) => r !== 'owner' || me.role === 'owner' || member.role === 'owner');
  const locked = (self && member.role === 'owner') || (member.role === 'owner' && me.role !== 'owner');
  const save = () => start(async () => {
    const r: Result = await updateTeamMemberAction(slug, member.id, { role });
    if (!r.ok) { setError(firstError(r)); return; }
    toast(r.message ?? 'Saved.');
    onClose();
    router.refresh();
  });
  return (
    <Drawer open onClose={onClose} title={member.name || member.email} sub={member.email}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} pending={pending} disabled={locked || role === member.role} data-testid="team-edit-save">Save changes</Button></>}>
      <div className="flex flex-col gap-5" data-testid="team-edit">
        {error && <Notice kind="danger">{error}</Notice>}
        {!isPropertyRole(member.role) && <Notice kind="warning">This person has a role the property product does not use ({member.role}). Choose one below.</Notice>}
        <Field label="Role" htmlFor="tm-edit-role" hint={isPropertyRole(role) ? PROPERTY_ROLE_LABELS[role].description : undefined}>
          <Select id="tm-edit-role" value={role} disabled={locked} onChange={(e) => setRole(e.target.value as Role)}>
            {!isPropertyRole(member.role) && <option value={member.role} disabled>{member.role}</option>}
            {options.map((r) => <option key={r} value={r}>{PROPERTY_ROLE_LABELS[r].label}</option>)}
          </Select>
        </Field>
        {locked && <p className="text-xs text-fg-2">{self ? 'Make someone else an owner first, then they can change your role.' : 'Only an owner can change an owner.'}</p>}
      </div>
    </Drawer>
  );
}

export function TeamSettings({ slug, me, members, invites, readOnly }: { slug: string; me: { userId: string; role: Role }; members: Member[]; invites: Invite[]; readOnly: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; email: string } | null>(null);
  const active = useMemo(() => members.filter((m) => m.status === 'active').length, [members]);

  const act = async (key: string, fn: () => Promise<Result>, email?: string) => {
    if (busy) return;
    setBusy(key);
    try {
      const r = await fn();
      if (!r.ok) { toast(r.error ?? 'Something went wrong.', 'error'); return; }
      if (r.data && !r.data.delivered && r.data.link && email) setLink({ url: r.data.link, email });
      if (r.message) toast(r.message);
      router.refresh();
    } finally { setBusy(null); }
  };
  const confirmAnd = (text: string, key: string, fn: () => Promise<Result>, email?: string) => { if (window.confirm(text)) void act(key, fn, email); };

  return (
    <>
      <PageTitle
        title="Team"
        sub="One login per person. A role applies only inside this workspace. Owners and admins manage the team."
        actions={<Button icon={<Plus className="size-4" />} disabled={readOnly} onClick={() => setInviting(true)} data-testid="team-invite-open">Invite people</Button>}
      />
      {readOnly && <Notice kind="info">You can look at the team, but changes are off here.</Notice>}
      {link && (
        <Card className="p-5">
          <LinkBox url={link.url} email={link.email} />
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => setLink(null)}>Hide link</Button>
        </Card>
      )}

      <Card className="overflow-hidden" data-testid="team-members">
        <CardHeader className="px-5 pt-5" title="People" sub={`${active} active${invites.length ? ` · ${invites.length} invited` : ''}`} />
        <ul className="mt-3 divide-y divide-subtle border-t border-subtle">
          {members.map((m) => (
            <li key={m.id} className={cx('flex flex-wrap items-center gap-3 px-5 py-3', m.status === 'disabled' && 'opacity-70')} data-testid="team-member" data-email={m.email}>
              <Avatar name={m.name || m.email} src={m.image} size={36} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{m.name || m.email.split('@')[0]}{m.userId === me.userId && <span className="ms-1.5 text-xs font-medium text-fg-2">(you)</span>}</p>
                <p className="truncate text-xs text-fg-2">{m.email}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <RoleChip role={m.role} />
                {m.status === 'active' ? <Pill tone="success">Active</Pill> : <Pill tone="neutral">Disabled</Pill>}
              </div>
              {!readOnly && (
                <div className="flex w-full gap-2 sm:w-auto">
                  <Button variant="secondary" size="sm" onClick={() => setEditing(m)} data-testid="team-edit-open">Change role</Button>
                  {m.userId !== me.userId && (
                    <Button variant={m.status === 'active' ? 'danger-ghost' : 'secondary'} size="sm" pending={busy === `s-${m.id}`} data-testid="team-toggle"
                      onClick={() => m.status === 'active'
                        ? confirmAnd(`Turn off ${m.email}'s access to this workspace? Their history stays.`, `s-${m.id}`, () => updateTeamMemberAction(slug, m.id, { status: 'disabled' }))
                        : void act(`s-${m.id}`, () => updateTeamMemberAction(slug, m.id, { status: 'active' }))}>
                      {m.status === 'active' ? 'Disable' : 'Enable'}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
          {invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-3" data-testid="team-invite" data-email={i.email}>
              <Avatar name={i.name || i.email} size={36} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{i.name || i.email.split('@')[0]}</p>
                <p className="truncate text-xs text-fg-2">{i.email} · link expires {new Date(i.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5"><RoleChip role={i.role} /><Pill tone="info">Invited</Pill></div>
              {!readOnly && (
                <div className="flex w-full gap-2 sm:w-auto">
                  <Button variant="secondary" size="sm" pending={busy === `r-${i.id}`} onClick={() => void act(`r-${i.id}`, () => resendTeamInviteAction(slug, i.id), i.email)} data-testid="team-resend">Resend</Button>
                  <Button variant="danger-ghost" size="sm" pending={busy === `x-${i.id}`} onClick={() => confirmAnd(`Cancel the invitation for ${i.email}? The link stops working.`, `x-${i.id}`, () => revokeTeamInviteAction(slug, i.id))} data-testid="team-revoke">Revoke</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="px-5 pt-5" title="What each role can do" sub="Money going out always needs a second person to approve it." />
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead>
              <tr className="border-t border-subtle text-fg-2">
                <th scope="col" className="px-5 py-3 text-start font-semibold">Can</th>
                {PROPERTY_ROLES.map((r) => <th key={r} scope="col" className="px-2 py-3 text-center font-semibold">{PROPERTY_ROLE_LABELS[r].label}</th>)}
              </tr>
            </thead>
            <tbody>
              {PROPERTY_PERMISSION_MATRIX.map((row) => (
                <tr key={row.key} className="border-t border-subtle">
                  <th scope="row" className="px-5 py-3 text-start font-medium">{row.label}</th>
                  {PROPERTY_ROLES.map((r) => (
                    <td key={r} className="px-2 py-3 text-center">
                      {row.roles.includes(r)
                        ? <span className="inline-grid size-7 place-items-center rounded-lg bg-success-bg text-success"><Check className="size-4" strokeWidth={2.5} aria-label="Yes" /></span>
                        : <Minus className="mx-auto size-4 text-fg-3" aria-label="No" />}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <InviteDrawer open={inviting} onClose={() => setInviting(false)} slug={slug} />
      <EditDrawer member={editing} onClose={() => setEditing(null)} slug={slug} me={me} />
    </>
  );
}
