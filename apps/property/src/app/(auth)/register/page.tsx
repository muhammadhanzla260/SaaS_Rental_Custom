import { AuthSplit, StartForm } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { PropertyHero } from '@/components/hero';
import { getSession } from '@/server/context';
import { registerStartAction } from '@/server/actions/auth';
import { SIGNUP_COUNTRIES } from '@/lib/countries';
import { WorkspaceForm } from './workspace-form';

export const metadata = { title: 'Start your free trial' };

/** Sign-up: 1 email + password, 2 the emailed code, 3 the workspace. */
export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ email?: string }> }) {
  const sp = await searchParams;
  const { lang, copy } = await authLang();
  const session = await getSession();
  return (
    <AuthSplit lang={lang} hero={<PropertyHero />}>
      {session?.user.emailVerified ? (
        <WorkspaceForm countries={SIGNUP_COUNTRIES.map((c) => ({ code: c.code, name: c.name }))} email={session.user.email} />
      ) : (
        <StartForm copy={copy} email={sp.email ?? ''} register={registerStartAction} />
      )}
    </AuthSplit>
  );
}
