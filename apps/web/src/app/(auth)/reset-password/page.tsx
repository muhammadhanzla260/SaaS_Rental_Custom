import { AuthHero, AuthSplit } from '@/components/auth/split';
import { authLang } from '@/components/auth/lang';
import { auth } from '@/server/auth';
import { ResetForm } from './reset-form';

export const metadata = { title: 'Choose a new password' };

/** Is the link still good? Checked when the page opens, not only on submit (DR-10). */
async function tokenValid(token: string | undefined): Promise<boolean> {
  if (!token || !/^[A-Za-z0-9_-]{10,200}$/.test(token)) return false;
  const v = await (await auth.$context).internalAdapter.findVerificationValue(`reset-password:${token}`);
  return !!v && new Date(v.expiresAt).getTime() > Date.now();
}

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token, error } = await searchParams;
  const { lang, copy } = await authLang();
  const ok = !error && (await tokenValid(token));
  return (
    <AuthSplit lang={lang} hero={<AuthHero vertical="events" lang={lang} />}>
      <ResetForm token={ok ? token! : null} invalid={!ok} copy={copy} />
    </AuthSplit>
  );
}
