import { AuthHero, AuthSplit } from '@/components/auth/split';
import { authLang } from '@/components/auth/lang';
import { getSession } from '@/server/context';
import { authHeroFor, carsEnabled, pickVertical } from '@/lib/features';
import { BusinessForm } from './business-form';
import { StartForm } from './start-form';

export const metadata = { title: 'Start your free trial' };

/**
 * Sign-up (DR-01 to DR-05, DR-11): 1 email + password, 2 the emailed code (/verify-email), 3 your business.
 * A signed-in person (code confirmed) goes straight to "Your business", e.g. to add another workspace.
 */
export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ vertical?: string; email?: string }> }) {
  const sp = await searchParams;
  const hero = authHeroFor(sp.vertical);
  const { lang, copy } = await authLang(hero === 'cars');
  const vertical = pickVertical(sp.vertical);
  const session = await getSession();
  const domain = process.env.PLATFORM_APP_DOMAIN || 'renthatch.org';
  return (
    <AuthSplit lang={lang} arabic={hero === 'cars'} hero={<AuthHero vertical={hero} lang={lang} />}>
      {session?.user.emailVerified ? (
        <BusinessForm copy={copy} domain={domain} vertical={vertical} signedIn={{ name: session.user.name, email: session.user.email }} />
      ) : (
        <StartForm copy={copy} vertical={vertical} email={sp.email ?? ''} chooseVertical={carsEnabled()} />
      )}
    </AuthSplit>
  );
}
