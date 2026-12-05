'use client';

import { useState, useTransition } from 'react';
import { Button } from '@/components/kit/core';
import { useToast } from '@/components/kit/overlays';
import type { ActionResult } from '@/lib/result';

type Action = (prev: unknown, form: FormData) => Promise<ActionResult>;

/** One box of CSV with two buttons: check (changes nothing) and import. */
export function ImportForm({ check, run }: { check: Action; run: Action }) {
  const toast = useToast();
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const go = (action: Action) => start(async () => {
    const f = new FormData();
    f.set('csv', csv);
    const r = await action(null, f);
    const text = r.ok ? (r.message ?? 'Done') : r.error;
    setResult({ ok: r.ok, text });
    toast(text, r.ok ? 'ok' : 'error');
  });
  return (
    <div className="mt-3 flex flex-col gap-3" data-testid="import-form">
      <textarea name="csv" rows={10} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder="Paste the CSV here"
        className="mono rounded-lg border border-subtle bg-surface px-3 py-2 text-xs" aria-label="CSV" />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" pending={pending} disabled={!csv.trim()} onClick={() => go(check)}>Check</Button>
        <Button size="sm" pending={pending} disabled={!csv.trim()} onClick={() => go(run)}>Import</Button>
      </div>
      {result && <p role={result.ok ? 'status' : 'alert'} className={`text-sm ${result.ok ? 'text-success' : 'text-danger'}`}>{result.text}</p>}
    </div>
  );
}
