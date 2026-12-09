import { AuthSplit } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { AuthHero } from '@/components/auth/hero';
import { getSession } from '@/server/context';
import { carsEnabled, chosenVertical, pickVertical } from '@/lib/features';
import { BusinessForm } from './business-form';
import { StartForm } from '@rental/auth/ui';
import { registerStartAction } from '@/server/actions/auth';
import { rentsChoice } from '@/components/auth/rents-choice';

export const metadata = { title: 'Start your free trial' };

/**
 * Sign-up (DR-01 to DR-05, DR-11): 1 email + password, 2 the emailed code (/verify-email), 3 your business.
 * A signed-in person (code confirmed) goes straight to "Your business", e.g. to add another workspace.
 */
export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ vertical?: string; email?: string }> }) {
  const sp = await searchParams;
  const { lang, copy } = await authLang();
  const vertical = pickVertical(sp.vertical); // the picture beside the form only
  const chosen = chosenVertical(sp.vertical); // null: the form asks, nothing preselected
  const session = await getSession();
  const domain = process.env.PLATFORM_APP_DOMAIN || 'renthatch.org';
  return (
    <AuthSplit lang={lang} hero={<AuthHero vertical={vertical} lang={lang} />}>
      {session?.user.emailVerified ? (
        <BusinessForm copy={copy} domain={domain} vertical={chosen} chooseVertical={carsEnabled()} signedIn={{ name: session.user.name, email: session.user.email }} />
      ) : (
        <StartForm copy={copy} email={sp.email ?? ''} choice={rentsChoice(copy, chosen)} register={registerStartAction} />
      )}
    </AuthSplit>
  );
}
