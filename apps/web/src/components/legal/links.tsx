import Link from 'next/link';
import { LEGAL } from '@/lib/legal';

export function LegalLinks({ terms = 'Terms', privacy = 'Privacy Policy' }: { terms?: string; privacy?: string }) {
  const cls = 'inline-flex min-h-11 items-center underline-offset-2 hover:underline';
  return (
    <nav aria-label="Legal" className="flex flex-wrap items-center justify-center gap-x-5 text-[13px] text-fg-2">
      <Link href="/terms" prefetch={false} target="_blank" rel="noopener" className={cls}>{terms}</Link>
      <Link href="/privacy" prefetch={false} target="_blank" rel="noopener" className={cls}>{privacy}</Link>
      <a href={LEGAL.website} target="_blank" rel="noopener" className={cls}>renthatch.org</a>
    </nav>
  );
}
