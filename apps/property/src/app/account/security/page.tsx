import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { SecurityView } from '@rental/auth/ui';
import { mfaMode, mfaRequirement, type Role, safeNextPath } from '@rental/kernel';
import { listUserTenants, twoFactorEnabledFor } from '@rental/platform';
import { Wordmark } from '@rental/ui';
import { requireUser } from '@/server/context';
import { db } from '@/server/db';

export const metadata = { title: 'Account security' };

/** Two-step verification for the signed-in person (the shared screen). */
export default async function AccountSecurityPage({ searchParams }: { searchParams: Promise<{ required?: string; next?: string }> }) {
  const user = await requireUser('/account/security');
  const sp = await searchParams;
  const [enabled, orgs] = await Promise.all([twoFactorEnabledFor(db, { userId: user.id }), listUserTenants(db, user.id)]);
  // Sent here by a workspace that requires it (some require it of every team member, whatever the role).
  const need = sp.required ? 'required' : mfaRequirement(orgs.map((o) => o.role as Role), mfaMode(process.env));
  const back = safeNextPath(sp.next) ?? '/';
  const forced = !!sp.required && !enabled;
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-xl flex-col px-[var(--gutter)] py-10">
      <Wordmark dark />
      {!forced && (
        <Link href={back} className="mt-10 inline-flex items-center gap-1.5 self-start text-sm font-semibold text-fg-2 hover:text-fg">
          <ArrowLeft className="size-4" /> Back
        </Link>
      )}
      <h1 className="anim-rise mt-6 font-display text-[34px] font-extrabold tracking-[-0.02em] text-fg">Account security</h1>
      <p className="mt-1 text-fg-2">Signed in as {user.email}</p>
      <SecurityView enabled={enabled} requirement={need} forced={forced} next={back} />
    </main>
  );
}
