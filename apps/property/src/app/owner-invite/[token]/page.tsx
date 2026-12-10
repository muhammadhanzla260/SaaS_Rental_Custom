import { loginExists } from '@rental/platform';
import { findPortalInvite } from '@rental/property/server';
import { LinkButton, Notice } from '@rental/ui';
import { getSession } from '@/server/context';
import { db } from '@/server/db';
import { Accept } from './accept';

export const metadata = { title: 'Your account' };

export default async function OwnerInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [session, inv] = await Promise.all([getSession(), findPortalInvite(db, token)]);
  const problem = !inv || inv.state === 'invalid' ? 'This invitation link is not valid. Ask for a new one.'
    : inv.state === 'used' ? 'This invitation has already been used. Sign in instead.'
    : inv.state === 'expired' ? 'This invitation has expired. Ask for a new one.' : null;
  const hasLogin = inv && !problem && !session ? await loginExists(db, inv.email) : false;
  const back = `/${inv?.kind ?? 'owner'}-invite/${token}`;

  return (
    <main id="main" className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-10">
      {problem || !inv ? (
        <>
          <h1 className="font-display text-2xl font-extrabold">Invitation unavailable</h1>
          <Notice kind="warning" className="mt-4">{problem}</Notice>
          <LinkButton href="/sign-in" variant="secondary" className="mt-5">Go to sign in</LinkButton>
        </>
      ) : (
        <>
          <h1 className="font-display text-2xl font-extrabold">Your {inv.kind} account with {inv.business}</h1>
          <p className="mt-2 text-fg-2">{inv.kind === 'owner' ? 'See your properties, balances, payouts and monthly statements.' : 'See your rent, payments and deposit.'} Signing in as <strong>{inv.email}</strong>.</p>
          {session && session.user.email.toLowerCase() !== inv.email.toLowerCase() ? (
            <Notice kind="warning" className="mt-5">You are signed in as {session.user.email}. Sign out, then open this link again.</Notice>
          ) : session ? (
            <Accept token={token} mode="accept" defaultName="" />
          ) : hasLogin ? (
            <LinkButton href={`/sign-in?next=${encodeURIComponent(back)}&email=${encodeURIComponent(inv.email)}`} size="lg" className="mt-6">Sign in to continue</LinkButton>
          ) : (
            <Accept token={token} mode="create" defaultName={inv.party_name} />
          )}
        </>
      )}
    </main>
  );
}
