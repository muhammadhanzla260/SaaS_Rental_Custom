'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Camera, Paperclip } from 'lucide-react';

/**
 * A file field that looks like a button (QA: the bare browser input read as "no attachment option").
 * The real input stays in the form, visually hidden, so the form posts and shrinks photos as before.
 */
export function FilePick({ name, label, button, accept, multiple, required, capture, photo, hint, large }: {
  name: string; label: string; button?: string; accept?: string; multiple?: boolean; required?: boolean; capture?: 'environment' | 'user'; photo?: boolean; hint?: string; large?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const clear = () => setFiles([]);
    form.addEventListener('reset', clear);
    return () => form.removeEventListener('reset', clear);
  }, []);
  const Icon = photo ? Camera : Paperclip;
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <span className="font-semibold">{label}</span>
      <label htmlFor={id} className={`inline-flex w-fit cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3 font-semibold text-accent-text hover:bg-surface-2 focus-within:outline focus-within:outline-2 focus-within:outline-accent ${large ? 'min-h-12 text-base' : 'min-h-10'}`}>
        <Icon className="size-4" aria-hidden="true" />
        {files.length ? (multiple ? 'Change files' : 'Change file') : button ?? (multiple ? 'Add files' : 'Add a file')}
        <input ref={ref} id={id} type="file" name={name} accept={accept} multiple={multiple} required={required} capture={capture} className="sr-only"
          onChange={(e) => setFiles(Array.from(e.currentTarget.files ?? []).map((f) => f.name))} />
      </label>
      <span className="text-xs text-fg-3" aria-live="polite">{files.length ? files.join(', ') : hint ?? 'No file chosen'}</span>
    </div>
  );
}
