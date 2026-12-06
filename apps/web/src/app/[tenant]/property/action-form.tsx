'use client';

import { useRef, useState, useTransition, type ReactNode } from 'react';
import { Button } from '@/components/kit/core';
import { useToast } from '@/components/kit/overlays';
import type { ActionResult } from '@/lib/result';
import { shrinkImage, UPLOAD_MAX_BYTES, UPLOAD_TOO_BIG } from '@/lib/shrink-image';

type Action = (prev: unknown, form: FormData) => Promise<ActionResult>;

/** A form that runs a server action, shows what happened, and blocks double presses. */
export function ActionForm({ action, submit, variant = 'primary', size = 'sm', hidden, children, className, reset, testId, confirm, onDone }: {
  action: Action; submit: string; variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; size?: 'sm' | 'md' | 'lg'; hidden?: Record<string, string>;
  children?: ReactNode; className?: string; reset?: boolean; testId?: string;
  /** Asked before something that cannot be undone. */
  confirm?: string;
  /** Called after a successful action, e.g. to close a side panel. */
  onDone?: () => void;
}) {
  const toast = useToast();
  const ref = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    // A plain onSubmit keeps what was typed when the action refuses it.
    <form ref={ref} className={className} data-testid={testId} onSubmit={(e) => {
      e.preventDefault();
      if (confirm && !window.confirm(confirm)) return;
      const data = new FormData(e.currentTarget);
      startTransition(async () => {
        // Big phone photos are shrunk here; anything still too big is refused before it is sent.
        // Rebuilt key by key so a field with several files (multiple) keeps all of them.
        for (const k of new Set([...data.keys()])) {
          const all = data.getAll(k);
          if (!all.some((v) => v instanceof File)) continue;
          data.delete(k);
          for (const v of all) {
            if (!(v instanceof File) || v.size === 0) { data.append(k, v); continue; }
            const small = await shrinkImage(v);
            if (small.size > UPLOAD_MAX_BYTES) { setError(UPLOAD_TOO_BIG); toast(UPLOAD_TOO_BIG, 'error'); return; }
            data.append(k, small);
          }
        }
        // Shown from here, not from an effect: a successful action often removes this very form.
        const result = await action(null, data);
        setError(result.ok ? null : result.error);
        toast(result.ok ? (result.message ?? 'Saved') : result.error, result.ok ? 'ok' : 'error');
        if (result.ok && reset) ref.current?.reset();
        if (result.ok) onDone?.();
      });
    }}>
      {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <Button type="submit" size={size} variant={variant} pending={pending}>{submit}</Button>
      {error && <p role="alert" className="basis-full text-xs font-medium text-danger">{error}</p>}
    </form>
  );
}
