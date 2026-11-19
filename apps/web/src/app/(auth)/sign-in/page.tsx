import { redirect } from 'next/navigation';
import { AuthHero, AuthSplit } from '@/components/auth/split';
import { authLang } from '@/components/auth/lang';
import { getSession } from '@/server/context';
import { landingFor } from '@/server/landing';
import { SignInForm } from './sign-in-form';

export const metadata = { title: 'Sign in' };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string; email?: string; error?: string; vertical?: string; reason?: string }> }) {
  const sp = await searchParams;
  const session = await getSession();
  if (session?.user.emailVerified) redirect(await landingFor(session.user.id, sp.next));
  const { lang, copy } = await authLang();
  const vertical = sp.vertical === 'events' ? 'events' : 'cars';
  return (
    <AuthSplit lang={lang} hero={<AuthHero vertical={vertical} lang={lang} />}>
      <SignInForm copy={copy} next={sp.next ?? null} email={sp.email ?? ''} linkError={sp.error ?? null} expired={sp.reason === 'expired' || !!sp.next} vertical={vertical} />
    </AuthSplit>
  );
}
