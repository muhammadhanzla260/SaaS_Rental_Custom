import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandMark, PRODUCT_NAME } from '@rental/ui';
import type { AuthLang } from './copy';
import { LegalLinks } from '@rental/ui/legal';
import { AUTH_COPY } from './copy';
import { LangSwitch } from './lang-switch';

/** Set NEXT_PUBLIC_AUTH_ARABIC=true for a market that needs the Arabic screens. */
const ARABIC = process.env.NEXT_PUBLIC_AUTH_ARABIC === 'true';

/**
 * Two-panel auth screen: ink story on the left (desktop), the form on the right. The language decides
 * the direction (Arabic mirrors the layout through logical CSS); the switch is on every auth screen.
 */
export function AuthSplit({ hero, children, lang = 'en' }: { hero: ReactNode; children: ReactNode; lang?: AuthLang }) {
  return (
    <div lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} className="grid min-h-dvh grid-cols-1 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
      <aside className="ink-grid relative hidden overflow-hidden text-white lg:flex lg:flex-col lg:px-[clamp(40px,4.5vw,88px)] lg:py-14">
        <div aria-hidden="true" className="pointer-events-none absolute -right-40 -top-40 size-[520px] rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--accent)_35%,transparent),transparent_65%)]" />
        <Link href="/sign-in" className="relative inline-flex items-center gap-2.5">
          <BrandMark size={44} />
          <span className="font-display text-2xl font-bold tracking-[-0.01em]">{PRODUCT_NAME}</span>
        </Link>
        <div className="relative flex flex-1 flex-col justify-center py-10">{hero}</div>
      </aside>
      <main id="main" className="flex min-w-0 flex-col bg-canvas px-[var(--gutter)] pb-10 pt-[max(1.5rem,env(safe-area-inset-top))]">
        <div className="mb-8 flex items-center justify-between gap-3">
          <Link href="/sign-in" className="inline-flex min-h-11 items-center gap-2.5 lg:invisible">
            <BrandMark size={34} dark />
            <span className="font-display text-xl font-bold tracking-[-0.01em] text-fg">{PRODUCT_NAME}</span>
          </Link>
          {/* US businesses are not offered Arabic; someone already reading it can always switch back (QA RL-07). */}
          {(ARABIC || lang === 'ar') && <LangSwitch lang={lang} />}
        </div>
        <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center">{children}</div>
        <footer className="mt-8"><LegalLinks terms={AUTH_COPY[lang].terms} privacy={AUTH_COPY[lang].privacy} /></footer>
      </main>
    </div>
  );
}

export function HeroTitle({ children }: { children: ReactNode }) {
  return <h1 className="anim-rise font-display text-[clamp(44px,5.6vw,84px)] font-extrabold leading-[0.95] tracking-[-0.035em]">{children}</h1>;
}

export function HeroSub({ children }: { children: ReactNode }) {
  return <p className="anim-rise mt-6 max-w-xl text-lg leading-relaxed text-[#A3ABB9]" style={{ ['--d' as string]: '120ms' }}>{children}</p>;
}
