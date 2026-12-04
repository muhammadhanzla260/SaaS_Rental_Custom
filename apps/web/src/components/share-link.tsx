'use client';

import { Copy, MessageCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { renderSVG } from 'uqr';
import { Button } from '@/components/kit';

/**
 * The customer's link, visible (not only a "copied" toast): a field to select, Copy, a QR code to
 * scan at the counter, and a WhatsApp message (DR-29).
 */
export function ShareLink({ url, message }: { url: string; message: string }) {
  const [copied, setCopied] = useState(false);
  const qr = useMemo(() => renderSVG(url, { border: 2 }), [url]);
  const wa = `https://wa.me/?text=${encodeURIComponent(`${message} ${url}`)}`;
  return (
    <div className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-subtle p-3 sm:flex-row sm:items-start" data-testid="share-link">
      <div className="size-28 shrink-0 self-center rounded-md bg-white p-1 [&_svg]:size-full" role="img" aria-label="QR code of the customer link" dangerouslySetInnerHTML={{ __html: qr }} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <label htmlFor="share-url" className="text-[13px] font-semibold text-fg">Customer link</label>
        <input id="share-url" readOnly value={url} dir="ltr" onFocus={(e) => e.currentTarget.select()} className="mono h-10 w-full min-w-0 rounded-[var(--radius-control)] border border-control bg-sunken px-2 text-[12px] text-fg" data-testid="customer-link" />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<Copy className="size-4" />} onClick={async () => { await navigator.clipboard?.writeText(url).catch(() => {}); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</Button>
          <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 rounded-[var(--radius-control)] border border-subtle px-3 text-sm font-semibold text-fg hover:bg-sunken">
            <MessageCircle className="size-4" aria-hidden="true" /> Send on WhatsApp
          </a>
        </div>
      </div>
    </div>
  );
}
