import { LEGAL } from '@/lib/legal';

/** How a signed-in person reaches Rent Hatch support. The address and number are shown, not hidden behind a link. */
export function SupportContact({ className = 'underline' }: { className?: string }) {
  return (
    <span>
      Email <a className={className} href={`mailto:${LEGAL.emails.support}`}>{LEGAL.emails.support}</a> or call{' '}
      <a className={`${className} whitespace-nowrap`} href={`tel:${LEGAL.phone.replace(/[^+0-9]/g, '')}`}>{LEGAL.phone}</a>.
    </span>
  );
}
