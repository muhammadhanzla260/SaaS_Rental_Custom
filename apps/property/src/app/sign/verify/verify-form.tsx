'use client';

import { useActionState, useState } from 'react';
import { Button, Notice } from '@rental/ui';
import { verifyAction, type VerifyResult } from './actions';

/** The same limit as the server's (actions.ts): checked here first, so a large file gets a plain answer instead of a failed upload. */
const MAX = 4 * 1024 * 1024;

export function VerifyForm() {
  const [result, action, pending] = useActionState<VerifyResult, FormData>(verifyAction, { state: 'idle' });
  const [tooBig, setTooBig] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <form action={action} className="flex flex-col gap-3" data-testid="verify-form"
        onSubmit={(e) => { const f = (e.currentTarget.elements.namedItem('file') as HTMLInputElement | null)?.files?.[0]; const big = !!f && f.size > MAX; setTooBig(big); if (big) e.preventDefault(); }}>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          The signed PDF
          <input type="file" name="file" accept="application/pdf" required className="text-sm font-normal" onChange={() => setTooBig(false)} />
          <span className="text-xs font-normal text-fg-3">Up to 4 MB.</span>
        </label>
        <Button type="submit" pending={pending} className="self-start">Check it</Button>
      </form>
      <div aria-live="polite" data-testid="verify-result">
        {result.state === 'match' && (
          <Notice kind="success">
            This is exactly the copy signed through Rent Hatch: {result.title} ({result.number}) from {result.business}, signed by everyone on {result.completedAt}
            {result.signers.length ? ` (${result.signers.join(', ')})` : ''}. Not one byte has changed since.
          </Notice>
        )}
        {result.state === 'no_match' && <Notice kind="warning">We have no signed copy that matches this file exactly. It may have been changed, saved again, or printed and scanned, or it was not signed through Rent Hatch. Ask the sender for the copy they emailed.</Notice>}
        {result.state === 'not_pdf' && <Notice kind="warning">Choose the signed copy as a PDF.</Notice>}
        {(tooBig || result.state === 'too_big') && <Notice kind="warning">That file is larger than 4 MB, so it cannot be checked here. Ask the office that sent it to confirm it for you.</Notice>}
        {result.state === 'error' && <Notice kind="danger">Something went wrong on our side. Please try again.</Notice>}
      </div>
    </div>
  );
}
