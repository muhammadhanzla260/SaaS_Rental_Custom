'use client';

import { useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Button, Drawer } from '@rental/ui';
import type { ActionResult } from '@rental/kernel';
import { ActionForm } from './action-form';

/** A button that opens a short form in a side panel, so the page itself stays a clean list. */
export function Panel({ label, title, sub, action, submit, testId, defaultOpen, variant = 'primary', hidden, plus = true, parts, children }: {
  label: string; title: string; sub?: string; action: (prev: unknown, form: FormData) => Promise<ActionResult<{ href?: string } | undefined>>; submit: string;
  testId?: string; defaultOpen?: boolean; variant?: 'primary' | 'secondary'; hidden?: Record<string, string>; plus?: boolean; children: ReactNode;
  /** Big PDFs go up in parts through this action. */
  parts?: (prev: unknown, form: FormData) => Promise<ActionResult>;
}) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)} icon={plus ? <Plus className="size-4" aria-hidden="true" /> : undefined}>{label}</Button>
      <Drawer open={open} onClose={() => setOpen(false)} title={title} sub={sub}>
        <ActionForm action={action} submit={submit} hidden={hidden} testId={testId} parts={parts} onDone={() => setOpen(false)}
          className="stack flex flex-col gap-4 [&>button]:mt-2 [&>button]:self-start">
          {children}
        </ActionForm>
      </Drawer>
    </>
  );
}
