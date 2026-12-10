'use client';

import { Check, Copy, ExternalLink } from 'lucide-react';
import { useState } from 'react';

/** A private link staff can read, copy or open (QA DR-20: the vendor's job link). */
export function CopyLink({ url, label, testId }: { url: string; label: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  const btn = 'inline-flex min-h-11 items-center gap-1.5 rounded-md border border-subtle px-3 text-sm font-semibold hover:bg-surface-2';
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <label className="text-xs font-semibold text-fg-3" htmlFor={`${testId ?? 'link'}-url`}>{label}</label>
      <input id={`${testId ?? 'link'}-url`} readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="mono h-11 w-full rounded-md border border-control bg-surface-2 px-3 text-xs" />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={async () => {
          try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the field can still be copied by hand */ }
        }}>
          {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}{copied ? 'Copied' : 'Copy link'}
        </button>
        <a className={btn} href={url} target="_blank" rel="noreferrer"><ExternalLink className="size-4" aria-hidden="true" />Open vendor view</a>
      </div>
      <span aria-live="polite" className="sr-only">{copied ? 'Link copied' : ''}</span>
    </div>
  );
}
