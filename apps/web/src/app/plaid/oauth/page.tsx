import { requireUser } from '@/server/context';
import { PlaidReturn } from './plaid-return';

export const metadata = { title: 'Connecting your bank', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/**
 * Where a bank that signs in on its own site (OAuth, e.g. Chase) sends the person back. This address is
 * PLAID_REDIRECT_URI and is registered in the Plaid dashboard. Plaid is reopened to finish.
 */
export default async function PlaidOAuthPage() {
  await requireUser('/plaid/oauth');
  return (
    <main id="main" className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col items-center justify-center gap-4 px-4 text-center">
      <PlaidReturn />
    </main>
  );
}
