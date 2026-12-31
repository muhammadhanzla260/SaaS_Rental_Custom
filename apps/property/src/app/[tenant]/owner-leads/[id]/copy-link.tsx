'use client';

import { useState } from 'react';
import { Button } from '@rental/ui';

/** The owner's private link, to paste into a text or chat when email is not enough. */
export function CopyLink({ url, label = 'Copy the owner\'s link', hint = 'To send it by text or WhatsApp as well.' }: { url: string; label?: string; hint?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="agreement-link">
      <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard.writeText(url).then(() => setCopied(true)); }}>{copied ? 'Copied' : label}</Button>
      {hint && <span className="text-fg-3">{hint}</span>}
    </div>
  );
}
