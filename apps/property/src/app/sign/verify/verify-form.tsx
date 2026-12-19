'use client';

import { useActionState } from 'react';
import { Button, Notice } from '@rental/ui';
import { verifyAction, type VerifyResult } from './actions';

export function VerifyForm() {
  const [result, action, pending] = useActionState<VerifyResult, FormData>(verifyAction, { state: 'idle' });
  return (
    <div className="flex flex-col gap-4">
      <form action={action} className="flex flex-col gap-3" data-testid="verify-form">
        <label className="flex flex-col gap-1 text-sm font-semibold">
          The signed PDF
          <input type="file" name="file" accept="application/pdf" required className="text-sm font-normal" />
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
        {result.state === 'too_big' && <Notice kind="warning">That file is too large to be one of our signed copies.</Notice>}
        {result.state === 'error' && <Notice kind="danger">Something went wrong on our side. Please try again.</Notice>}
      </div>
    </div>
  );
}
