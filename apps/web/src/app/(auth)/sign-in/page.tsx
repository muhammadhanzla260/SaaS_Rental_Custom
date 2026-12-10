import { redirect } from 'next/navigation';
import { AuthSplit } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { AuthHero } from '@/components/auth/hero';
import { getSession } from '@/server/context';
import { landingFor } from '@/server/landing';
import { SignInForm } from '@rental/auth/ui';
import { landingAction } from '@/server/actions/auth';
import { verticalQuery } from '@/components/auth/rents-choice';

export const metadata = { title: 'Sign in' };

import { chosenVertical, pickVertical } from '@/lib/features';

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string; email?: string; error?: string; vertical?: string; reason?: string }> }) {
  const sp = await searchParams;
  const session = await getSession();
  if (session?.user.emailVerified) redirect(await landingFor(session.user.id, sp.next));
  const { lang, copy } = await authLang();
  const vertical = pickVertical(sp.vertical);
  return (
    <AuthSplit lang={lang} hero={<AuthHero vertical={vertical} lang={lang} />}>
      <SignInForm copy={copy} next={sp.next ?? null} email={sp.email ?? ''} linkError={sp.error ?? null} expired={sp.reason === 'expired' || !!sp.next} query={verticalQuery(chosenVertical(sp.vertical))} landing={landingAction} />
    </AuthSplit>
  );
}
