import Link from 'next/link';
import type { ReactNode } from 'react';
import { Wordmark } from '@/components/kit';
import { LEGAL } from '@/lib/legal';
import { LegalLinks } from './links';

export type LegalSection = { id: string; title: string; body: ReactNode };

/** Public legal document: no session, readable on a phone, with a contents list and contact block. */
export function LegalDocument({ title, intro, sections }: { title: string; intro: ReactNode; sections: LegalSection[] }) {
  return (
    <div className="min-h-dvh bg-canvas">
      <main id="main" className="mx-auto max-w-3xl px-[var(--gutter)] py-10 sm:py-14">
        <Link href="/sign-in" className="inline-flex min-h-11 items-center"><Wordmark dark /></Link>
        <h1 className="mt-8 font-display text-3xl font-extrabold tracking-[-0.02em] text-fg sm:text-4xl">{title}</h1>
        <p className="mt-2 text-sm text-fg-2">Effective date: {LEGAL.effectiveDate}</p>
        <div className="legal-body mt-6">{intro}</div>
        <nav aria-label="Contents" className="mt-8">
          <h2 className="text-sm font-semibold text-fg">Contents</h2>
          <ol className="mt-2 grid list-decimal gap-x-8 ps-5 text-sm text-fg-2 sm:grid-cols-2">
            {sections.map((s) => <li key={s.id}><a href={`#${s.id}`} className="inline-block py-1.5 text-accent-text underline">{s.title}</a></li>)}
          </ol>
        </nav>
        {sections.map((s, i) => (
          <section key={s.id} id={s.id} className="mt-10 scroll-mt-6">
            <h2 className="font-display text-xl font-bold text-fg">{i + 1}. {s.title}</h2>
            <div className="legal-body mt-3">{s.body}</div>
          </section>
        ))}
        <section className="mt-10 border-t border-black/10 pt-6">
          <h2 className="font-display text-xl font-bold text-fg">Contact</h2>
          <address className="legal-body mt-3 not-italic">
            <p>{LEGAL.legalName || LEGAL.brand}{LEGAL.address && <><br />{LEGAL.address}</>}</p>
            <p>
              Phone: <a href={`tel:${LEGAL.phone.replace(/[^+\d]/g, '')}`}>{LEGAL.phone}</a><br />
              Support: <a href={`mailto:${LEGAL.emails.support}`}>{LEGAL.emails.support}</a><br />
              Privacy requests: <a href={`mailto:${LEGAL.emails.privacy}`}>{LEGAL.emails.privacy}</a><br />
              Security reports: <a href={`mailto:${LEGAL.emails.security}`}>{LEGAL.emails.security}</a><br />
              Website: <a href={LEGAL.website} target="_blank" rel="noopener">renthatch.org</a>
            </p>
          </address>
        </section>
        <footer className="mt-10 border-t border-black/10 pt-4"><LegalLinks /></footer>
      </main>
    </div>
  );
}
