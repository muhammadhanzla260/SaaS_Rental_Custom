import { findInvitation, loginExists } from '@rental/platform';
import { isPropertyRole, PROPERTY_ROLE_LABELS } from '@rental/property';
import { LinkButton, Notice, Pill } from '@rental/ui';
import { getSession } from '@/server/context';
import { db } from '@/server/db';
import { AcceptTeamInvite } from './accept';

export const metadata = { title: 'Join a workspace' };

/** A staff invitation from the Team screen: sign in or create a login, then join the workspace. */
export default async function TeamInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [session, inv] = await Promise.all([getSession(), findInvitation(db, token)]);
  const back = `/invite/${token}`;
  const problem = !inv || inv.revokedAt ? 'This invitation link is not valid. Ask for a new one.'
    : inv.acceptedAt ? 'This invitation has already been used. Sign in instead.'
    : inv.expiresAt < new Date() ? 'This invitation has expired. Ask whoever invited you for a new one.'
    : inv.tenantStatus === 'closed' ? 'This workspace has been closed.' : null;
  const hasLogin = inv && !problem && !session ? await loginExists(db, inv.email) : false;
  const role = inv && isPropertyRole(inv.role) ? PROPERTY_ROLE_LABELS[inv.role] : null;

  return (
    <main id="main" className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-10" data-testid="team-invite-page">
      {problem || !inv ? (
        <>
          <h1 className="font-display text-2xl font-extrabold">Invitation unavailable</h1>
          <Notice kind="warning" className="mt-4">{problem}</Notice>
          <LinkButton href="/sign-in" variant="secondary" className="mt-5">Go to sign in</LinkButton>
        </>
      ) : (
        <>
          {role && <Pill tone="info" className="self-start">{role.label}</Pill>}
          <h1 className="mt-3 font-display text-2xl font-extrabold">Join {inv.tenantName} on Rent Hatch</h1>
          <p className="mt-2 text-fg-2">{role?.description ?? 'Your role decides what you can do.'} Signing in as <strong>{inv.email}</strong>.</p>
          {session && session.user.email.toLowerCase() !== inv.email.toLowerCase() ? (
            <Notice kind="warning" className="mt-5">You are signed in as {session.user.email}, but this invitation is for {inv.email}. Sign out, then open this link again.</Notice>
          ) : session ? (
            <AcceptTeamInvite token={token} mode="accept" defaultName="" />
          ) : hasLogin ? (
            <div className="mt-6 flex flex-col gap-3">
              <p className="text-[15px]"><strong>{inv.email}</strong> already has a login.</p>
              <LinkButton href={`/sign-in?next=${encodeURIComponent(back)}&email=${encodeURIComponent(inv.email)}`} size="lg">Sign in to accept</LinkButton>
            </div>
          ) : (
            <AcceptTeamInvite token={token} mode="create" defaultName={inv.name ?? ''} />
          )}
        </>
      )}
    </main>
  );
}
