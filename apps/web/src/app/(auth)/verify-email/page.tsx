import { redirect } from 'next/navigation';
import { AuthSplit } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { AuthHero } from '@/components/auth/hero';
import { getSession } from '@/server/context';
import { VerifyForm } from '@rental/auth/ui';
import { resendCodeAction } from '@/server/actions/auth';
import { verticalQuery } from '@/components/auth/rents-choice';
import { chosenVertical, pickVertical } from '@/lib/features';

export const metadata = { title: 'Check your email' };

/** Sign-up screen 2: the 6-digit code (DR-03, QA JG-02). */
export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ email?: string; vertical?: string; rents?: string }> }) {
  const sp = await searchParams;
  // ?vertical= since the auth screens moved to @rental/auth; ?rents= from addresses made before.
  const vertical = pickVertical(sp.vertical ?? sp.rents);
  const chosen = chosenVertical(sp.vertical ?? sp.rents);
  const session = await getSession();
  if (session?.user.emailVerified) redirect(`/register${chosen ? `?vertical=${chosen}` : ''}`);
  const email = (sp.email ?? '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) redirect('/register');
  const { lang, copy } = await authLang();
  return (
    <AuthSplit lang={lang} hero={<AuthHero vertical={vertical} lang={lang} />}>
      <VerifyForm copy={copy} email={email} query={verticalQuery(chosen)} resendCode={resendCodeAction} />
    </AuthSplit>
  );
}
