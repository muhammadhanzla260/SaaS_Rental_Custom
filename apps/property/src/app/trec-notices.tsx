import { TREC_LINK_LABELS } from '@rental/property';
import type { BrokerNotices } from '@rental/property/server';

/**
 * The two links TREC asks a Texas broker to show on its website, in TREC's own words, at a readable
 * size. Shown when the workspace turns on "Show the TREC notices on public pages".
 */
export function TrecNotices({ notices }: { notices: BrokerNotices }) {
  if (!notices) return null;
  return (
    <nav aria-label="Texas Real Estate Commission notices" className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm" data-testid="trec-notices">
      {notices.iabsUrl && <a href={notices.iabsUrl} target="_blank" rel="noopener" className="text-accent-text underline underline-offset-2">{TREC_LINK_LABELS.iabs}</a>}
      <a href={notices.cnUrl} target="_blank" rel="noopener" className="text-accent-text underline underline-offset-2">{TREC_LINK_LABELS.cn}</a>
    </nav>
  );
}
