'use client';

import { startTransition, useActionState, useEffect, useRef, type ReactNode } from 'react';
import { Button } from '@/components/kit/core';
import { useToast } from '@/components/kit/overlays';
import type { ActionResult } from '@/lib/result';

type Action = (prev: unknown, form: FormData) => Promise<ActionResult>;

/** A form that runs a server action, shows what happened, and blocks double presses. */
export function ActionForm({ action, submit, variant = 'primary', hidden, children, className, reset, testId, confirm }: {
  action: Action; submit: string; variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; hidden?: Record<string, string>;
  children?: ReactNode; className?: string; reset?: boolean; testId?: string;
  /** Asked before something that cannot be undone. */
  confirm?: string;
}) {
  const toast = useToast();
  const ref = useRef<HTMLFormElement>(null);
  const [result, dispatch, pending] = useActionState<ActionResult | null, FormData>(action, null);
  useEffect(() => {
    if (!result) return;
    toast(result.ok ? (result.message ?? 'Saved') : result.error, result.ok ? 'ok' : 'error');
    if (result.ok && reset) ref.current?.reset();
  }, [result, toast, reset]);
  return (
    // A plain onSubmit keeps what was typed when the action refuses it.
    <form ref={ref} className={className} data-testid={testId} onSubmit={(e) => {
      e.preventDefault();
      if (confirm && !window.confirm(confirm)) return;
      const data = new FormData(e.currentTarget);
      startTransition(() => dispatch(data));
    }}>
      {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <Button type="submit" size="sm" variant={variant} pending={pending}>{submit}</Button>
      {result && !result.ok && <p role="alert" className="basis-full text-xs font-medium text-danger">{result.error}</p>}
    </form>
  );
}
