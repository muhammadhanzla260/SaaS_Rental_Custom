import { redirect } from 'next/navigation';
import { AuthHero, AuthSplit } from '@/components/auth/split';
import { authLang } from '@/components/auth/lang';
import { getSession } from '@/server/context';
import { VerifyForm } from './verify-form';
import { authHeroFor, pickVertical } from '@/lib/features';

export const metadata = { title: 'Check your email' };

/** Sign-up screen 2: the 6-digit code (DR-03, QA JG-02). */
export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ email?: string; rents?: string }> }) {
  const sp = await searchParams;
  const vertical = pickVertical(sp.rents);
  const session = await getSession();
  if (session?.user.emailVerified) redirect(`/register${vertical === 'events' ? '?vertical=events' : ''}`);
  const email = (sp.email ?? '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) redirect('/register');
  const hero = authHeroFor(sp.rents);
  const { lang, copy } = await authLang(hero === 'cars');
  return (
    <AuthSplit lang={lang} arabic={hero === 'cars'} hero={<AuthHero vertical={hero} lang={lang} />}>
      <VerifyForm copy={copy} email={email} vertical={vertical} />
    </AuthSplit>
  );
}
