import { redirect } from 'next/navigation';
import { AuthSplit, VerifyForm } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { PropertyHero } from '@/components/hero';
import { getSession } from '@/server/context';
import { resendCodeAction } from '@/server/actions/auth';

export const metadata = { title: 'Check your email' };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ email?: string }> }) {
  const sp = await searchParams;
  const session = await getSession();
  if (session?.user.emailVerified) redirect('/register');
  const email = (sp.email ?? '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) redirect('/register');
  const { lang, copy } = await authLang();
  return (
    <AuthSplit lang={lang} hero={<PropertyHero />}>
      <VerifyForm copy={copy} email={email} resendCode={resendCodeAction} />
    </AuthSplit>
  );
}
