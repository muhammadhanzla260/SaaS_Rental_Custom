import { redirect } from 'next/navigation';
import { AuthSplit, SignInForm } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { PropertyHero } from '@/components/hero';
import { getSession } from '@/server/context';
import { landingFor } from '@/server/landing';
import { landingAction } from '@/server/actions';

export const metadata = { title: 'Sign in' };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string; email?: string; error?: string; reason?: string }> }) {
  const sp = await searchParams;
  const session = await getSession();
  if (session?.user.emailVerified) redirect(await landingFor(session.user.id, sp.next));
  const { lang, copy } = await authLang();
  return (
    <AuthSplit lang={lang} hero={<PropertyHero />}>
      <SignInForm copy={copy} next={sp.next ?? null} email={sp.email ?? ''} linkError={sp.error ?? null} expired={sp.reason === 'expired' || !!sp.next} landing={landingAction} />
    </AuthSplit>
  );
}
