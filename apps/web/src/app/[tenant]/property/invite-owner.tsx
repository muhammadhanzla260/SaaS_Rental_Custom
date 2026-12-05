'use client';

import { useState, useTransition } from 'react';
import { Button } from '@/components/kit/core';
import { useToast } from '@/components/kit/overlays';
import { inviteOwnerAction, removeOwnerAccessAction } from '@/server/actions/owner-portal';

/** Invite an owner to their own read-only account, or take it away. */
export function InviteOwner({ slug, partyId, state }: { slug: string; partyId: string; state: 'active' | 'invited' | null }) {
  const toast = useToast();
  const [link, setLink] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const invite = () => start(async () => {
    const r = await inviteOwnerAction(slug, partyId);
    toast(r.ok ? r.message! : r.error, r.ok ? 'ok' : 'error');
    if (r.ok) setLink(r.data!.url);
  });
  const remove = () => start(async () => {
    if (!window.confirm('Remove this owner’s access?')) return;
    const r = await removeOwnerAccessAction(slug, partyId);
    toast(r.ok ? r.message! : r.error, r.ok ? 'ok' : 'error');
    if (r.ok) window.location.reload();
  });
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-fg-2">Owner login: {state === 'active' ? 'active' : state === 'invited' || link ? 'invited, not opened yet' : 'none'}</span>
      {state !== 'active' && <Button size="sm" variant="secondary" pending={pending} onClick={invite}>{state === 'invited' ? 'Send a new invite' : 'Invite owner'}</Button>}
      {state && <Button size="sm" variant="ghost" pending={pending} onClick={remove}>Remove access</Button>}
      {link && <input readOnly aria-label="Invitation link" data-testid="invite-link" value={link} onFocus={(e) => e.target.select()} className="mono w-full rounded-lg border border-control bg-sunken p-2 text-xs" />}
    </div>
  );
}
