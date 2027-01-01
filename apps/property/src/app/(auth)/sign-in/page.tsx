import { redirect } from 'next/navigation';
import { AuthSplit, SignInForm, type PortalSignIn } from '@rental/auth/ui';
import { authLang } from '@rental/auth/ui/server';
import { getTenantBySlug } from '@rental/platform';
import { findPortalInvite, type PortalKind } from '@rental/property/server';
import { PortalHero, PropertyHero } from '@/components/hero';
import { getSession } from '@/server/context';
import { db } from '@/server/db';
import { landingFor } from '@/server/landing';
import { landingAction } from '@/server/actions/auth';

export const metadata = { title: 'Sign in' };

/**
 * A tenant or owner sent here from their portal or invite sees the business that manages their home,
 * not the product's sales pitch (QA DR-14). Only the business name is shown, which the link already reveals.
 */
async function portalFor(next: string | undefined): Promise<PortalSignIn | null> {
  if (!next) return null;
  const home = /^\/(tenant|owner)\/([a-z0-9-]{1,60})(?:[/?#]|$)/.exec(next);
  if (home) {
    const t = await getTenantBySlug(db, home[2]!).catch(() => null);
    return t && t.status !== 'closed' ? { kind: home[1] as PortalKind, business: t.name } : null;
  }
  const invite = /^\/(?:tenant|owner)-invite\/([A-Za-z0-9_-]{20,64})(?:[/?#]|$)/.exec(next);
  if (invite) {
    const inv = await findPortalInvite(db, invite[1]!).catch(() => null);
    return inv && inv.state !== 'invalid' ? { kind: inv.kind, business: inv.business } : null;
  }
  return null;
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string; email?: string; error?: string; reason?: string }> }) {
  const sp = await searchParams;
  const session = await getSession();
  if (session?.user.emailVerified) redirect(await landingFor(session.user.id, sp.next));
  const { lang, copy } = await authLang();
  const portal = await portalFor(sp.next);
  return (
    <AuthSplit lang={lang} hero={portal ? <PortalHero {...portal} /> : <PropertyHero />}>
      <SignInForm copy={copy} next={sp.next ?? null} email={sp.email ?? ''} linkError={sp.error ?? null} expired={!portal && (sp.reason === 'expired' || (!!sp.next && !sp.next.startsWith('/invite/')))} landing={landingAction} portal={portal} />
    </AuthSplit>
  );
}
