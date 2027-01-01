import { redirect } from 'next/navigation';
import { AuthSplit, VerifyForm } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { PropertyHero } from '@/components/hero';
import { getSession } from '@/server/context';
import { resendCodeAction } from '@/server/actions/auth';

export const metadata = { title: 'Check your email' };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ email?: string; next?: string }> }) {
  const sp = await searchParams;
  const session = await getSession();
  // Only same-site paths, so the code screen can never send someone to another site.
  const next = sp.next && /^\/(?!\/)[^\s\\]*$/.test(sp.next) ? sp.next : null;
  if (session?.user.emailVerified) redirect(next ?? '/register');
  const email = (sp.email ?? '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) redirect('/register');
  const { lang, copy } = await authLang();
  return (
    <AuthSplit lang={lang} hero={<PropertyHero />}>
      <VerifyForm copy={copy} email={email} next={next} resendCode={resendCodeAction} />
    </AuthSplit>
  );
}
