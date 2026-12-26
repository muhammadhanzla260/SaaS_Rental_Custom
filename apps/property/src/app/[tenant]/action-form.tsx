'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition, type ReactNode } from 'react';
import type { ActionResult } from '@rental/kernel';
import { UPLOAD_PART_BYTES, UPLOAD_PARTS_MAX_BYTES } from '@rental/property';
import { Button, shrinkImage, UPLOAD_MAX_BYTES, UPLOAD_TOO_BIG, UPLOAD_TOTAL_TOO_BIG, useToast } from '@rental/ui';

type Action = (prev: unknown, form: FormData) => Promise<ActionResult<{ href?: string } | undefined>>;
type PartAction = (prev: unknown, form: FormData) => Promise<ActionResult>;

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Send a big PDF in parts, each under the host's limit; returns what the action needs to join them. */
async function sendInParts(file: File, upload: PartAction, progress: (text: string) => void): Promise<string | { error: string }> {
  const ids: string[] = [];
  const count = Math.ceil(file.size / UPLOAD_PART_BYTES);
  // A state change before the first await belongs to the transition and would show only at its end: wait a tick first.
  await Promise.resolve();
  for (let at = 0; at < file.size; at += UPLOAD_PART_BYTES) {
    progress(`Sending part ${ids.length + 1} of ${count}. Keep this page open.`);
    const part = new FormData();
    part.append('part', file.slice(at, at + UPLOAD_PART_BYTES));
    const r = await upload(null, part);
    if (!r.ok) return { error: r.error };
    ids.push(r.message!);
  }
  progress('Checking the file…');
  const sha256 = hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  return JSON.stringify({ ids, name: file.name, mime: file.type || 'application/pdf', size: file.size, sha256 });
}

/** A form that runs a server action, shows what happened, and blocks double presses. */
export function ActionForm({ action, submit, variant = 'primary', size = 'sm', hidden, children, className, reset, testId, confirm, onDone, parts }: {
  action: Action; submit: string; variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; size?: 'sm' | 'md' | 'lg'; hidden?: Record<string, string>;
  children?: ReactNode; className?: string; reset?: boolean; testId?: string;
  /** Asked before something that cannot be undone. */
  confirm?: string;
  /** Called after a successful action, e.g. to close a side panel. */
  onDone?: () => void;
  /** Lets a PDF bigger than one request go up in parts (forms from zipForm are often 5 MB or more). */
  parts?: PartAction;
}) {
  const router = useRouter();
  const toast = useToast();
  const ref = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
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
            if (parts && v.size > UPLOAD_MAX_BYTES && v.type === 'application/pdf') {
              const tooBig = `That PDF is larger than ${UPLOAD_PARTS_MAX_BYTES / 1024 / 1024} MB.`;
              if (v.size > UPLOAD_PARTS_MAX_BYTES) { setError(tooBig); toast(tooBig, 'error'); return; }
              const sent = await sendInParts(v, parts, setProgress).finally(() => setProgress(null));
              if (typeof sent !== 'string') { setError(sent.error); toast(sent.error, 'error'); return; }
              data.append(`${k}__parts`, sent);
              continue;
            }
            const small = await shrinkImage(v);
            if (small.size > UPLOAD_MAX_BYTES) { setError(UPLOAD_TOO_BIG); toast(UPLOAD_TOO_BIG, 'error'); return; }
            data.append(k, small);
          }
        }
        // One request carries every file, so together they must fit too: several photos are made smaller still.
        const sent = () => [...data.values()].filter((v): v is File => v instanceof File && v.size > 0);
        const total = () => sent().reduce((n, v) => n + v.size, 0);
        if (total() > UPLOAD_MAX_BYTES) {
          const share = Math.floor(UPLOAD_MAX_BYTES / sent().length);
          for (const k of new Set([...data.keys()])) {
            const all = data.getAll(k);
            if (!all.some((v) => v instanceof File)) continue;
            data.delete(k);
            for (const v of all) data.append(k, v instanceof File && v.size > 0 ? await shrinkImage(v, 1600, share, share) : v);
          }
          if (total() > UPLOAD_MAX_BYTES) { setError(UPLOAD_TOTAL_TOO_BIG); toast(UPLOAD_TOTAL_TOO_BIG, 'error'); return; }
        }
        // Shown from here, not from an effect: a successful action often removes this very form.
        const result = await action(null, data);
        setError(result.ok ? null : result.error);
        toast(result.ok ? (result.message ?? 'Saved') : result.error, result.ok ? 'ok' : 'error');
        if (result.ok && reset) ref.current?.reset();
        if (result.ok) onDone?.();
        if (result.ok && result.data?.href) router.push(result.data.href);
      });
    }}>
      {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <Button type="submit" size={size} variant={variant} pending={pending}>{submit}</Button>
      {progress && <p role="status" className="basis-full text-xs text-fg-2" data-testid="upload-progress">{progress}</p>}
      {/* Brought into view: in a side panel the toast sits under the dimmed page and the message is below the fold (QA DR-R06). */}
      {error && <p role="alert" ref={(el) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })} className="basis-full text-sm font-medium text-danger" data-testid="form-error">{error}</p>}
    </form>
  );
}
