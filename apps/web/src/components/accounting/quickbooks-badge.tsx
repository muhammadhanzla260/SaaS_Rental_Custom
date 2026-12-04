import Link from 'next/link';
import { AlertTriangle, Check, Clock } from 'lucide-react';
import { cx } from '@/components/kit';

export type QuickBooksBadgeData = {
  environment: 'sandbox' | 'production'; remoteId: string | null; syncedAt: string | null; state: 'synced' | 'waiting' | 'failed' | 'not_sent'; error: string | null;
};

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `on ${new Date(iso).toLocaleDateString()}`;
};

/** Where the record opens in QuickBooks Online. */
export function quickbooksUrl(env: 'sandbox' | 'production', kind: 'invoice' | 'customer', id: string) {
  const host = env === 'sandbox' ? 'https://app.sandbox.qbo.intuit.com' : 'https://app.qbo.intuit.com';
  return kind === 'invoice' ? `${host}/app/invoice?txnId=${encodeURIComponent(id)}` : `${host}/app/customerdetail?nameId=${encodeURIComponent(id)}`;
}

/**
 * "QuickBooks: Invoice Q-LEA-00002 · synced 2 min ago" on an order (or customer), linking to the record in QuickBooks.
 * Waiting and failed states say so (failed links to Settings › Accounting, where the reason and Retry are).
 */
export function QuickBooksBadge({ data, kind, label, slug, className }: { data: QuickBooksBadgeData | null; kind: 'invoice' | 'customer'; label: string; slug: string; className?: string }) {
  if (!data || data.state === 'not_sent') return null;
  const base = 'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs';
  if (data.state === 'failed') {
    return (
      <Link href={`/${slug}/settings/accounting`} className={cx(base, 'border-transparent bg-warning-bg text-warning-fg hover:underline', className)} title={data.error ?? undefined}>
        <AlertTriangle className="size-3.5 shrink-0" />
        <span className="truncate">QuickBooks: not sent yet{data.error ? ` · ${data.error.replace(/^QuickBooks said: /, '')}` : ''}</span>
      </Link>
    );
  }
  if (data.state === 'waiting' || !data.remoteId) {
    return (
      <span className={cx(base, 'border-subtle text-fg-2', className)}>
        <Clock className="size-3.5 shrink-0" />
        QuickBooks: {data.remoteId ? 'changes waiting to send' : 'waiting to send'}
      </span>
    );
  }
  return (
    <a href={quickbooksUrl(data.environment, kind, data.remoteId)} target="_blank" rel="noopener noreferrer" className={cx(base, 'border-subtle text-fg-2 hover:text-fg hover:underline', className)}>
      <Check className="size-3.5 shrink-0 text-success-fg" />
      <span className="truncate">QuickBooks: {label}{data.syncedAt ? ` · synced ${ago(data.syncedAt)}` : ''}</span>
    </a>
  );
}
