import { HeroSub, HeroTitle } from '@rental/auth/ui';

/** The picture beside the sign-in forms. */
export function PropertyHero() {
  return (
    <div>
      <HeroTitle>Your properties, leases and rent in one place.</HeroTitle>
      <HeroSub>Rent Hatch Property keeps owners, tenants and your team on the same page.</HeroSub>
    </div>
  );
}

/** The hero for a tenant or owner signing in to their portal: the managing business, no sales copy (QA DR-14). */
export function PortalHero({ kind, business }: { kind: 'tenant' | 'owner'; business: string }) {
  return (
    <>
      <p className="mb-4 text-sm font-semibold uppercase tracking-[0.12em] text-[#A3ABB9]">{kind === 'tenant' ? 'Tenant portal' : 'Owner portal'}</p>
      <HeroTitle>{business}</HeroTitle>
      <HeroSub>{kind === 'tenant' ? 'Pay rent, see your payments and documents, and ask for repairs.' : 'See your statements, payments, documents and repair approvals.'}</HeroSub>
    </>
  );
}
