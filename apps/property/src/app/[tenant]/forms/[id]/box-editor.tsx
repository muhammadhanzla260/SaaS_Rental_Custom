'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { FIXED_PREFIX, FORM_DATA_KEYS, fixedText } from '@rental/property';
import { saveFormBoxesAction } from '@/server/actions/forms';

/** A box on the page, in PDF points from the bottom left of its page. */
type Box = { id: string; page: number; x: number; y: number; w: number; h: number; type: 'text' | 'check'; fills: string };
type Viewport = { width: number; height: number; scale: number; convertToPdfPoint: (x: number, y: number) => number[]; convertToViewportPoint: (x: number, y: number) => number[] };

const GROUPS = [...new Set(FORM_DATA_KEYS.map((k) => k.group))];
const newId = () => Math.random().toString(36).slice(2, 10);
const label = (fills: string) => (fixedText(fills) !== null ? `“${fixedText(fills)}”` : FORM_DATA_KEYS.find((k) => k.key === fills)?.label ?? '');

/**
 * Draw boxes on a flat PDF (zipForm exports have no fill-in fields): drag on a page to draw one, then choose what
 * it fills with. Saved boxes fill every copy, and the signatures, dates and initials when people sign.
 */
export function BoxEditor({ slug, formId, initial, canEdit, version: startVersion }: { slug: string; formId: string; initial: Box[]; canEdit: boolean; version: string }) {
  const [boxes, setBoxes] = useState<Box[]>(initial);
  const version = useRef(startVersion);
  const [selected, setSelected] = useState<string | null>(null);
  const [finger, setFinger] = useState(false);
  const [tool, setTool] = useState<'text' | 'check'>('text');
  const [pages, setPages] = useState<Viewport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, startSaving] = useTransition();
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: 'draw' | 'move' | 'size'; page: number; sx: number; sy: number; box?: Box } | null>(null);
  const [draft, setDraft] = useState<{ page: number; l: number; t: number; w: number; h: number } | null>(null);

  // Show the PDF's pages with pdf.js.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        const doc = await pdfjs.getDocument({ url: `/${slug}/forms/${formId}/blank` }).promise;
        const width = Math.min(900, (wrap.current?.clientWidth ?? 900) - 4);
        const views: Viewport[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          const base = page.getViewport({ scale: 1 });
          views.push(page.getViewport({ scale: width / base.width }) as unknown as Viewport);
        }
        if (cancelled) return;
        setPages(views);
        // The canvases exist after the render that shows them.
        requestAnimationFrame(async () => {
          for (let i = 1; i <= doc.numPages; i++) {
            const canvas = canvases.current[i - 1];
            if (!canvas || cancelled) continue;
            const page = await doc.getPage(i);
            const vp = views[i - 1]!;
            const ratio = window.devicePixelRatio || 1;
            canvas.width = Math.floor(vp.width * ratio);
            canvas.height = Math.floor(vp.height * ratio);
            await page.render({ canvas, viewport: page.getViewport({ scale: vp.scale * ratio }) }).promise;
          }
        });
      } catch {
        if (!cancelled) setError('The form could not be shown. Reload the page; if it keeps failing, upload the PDF again.');
      }
    })();
    return () => { cancelled = true; };
  }, [slug, formId]);

  const screen = (b: Box) => {
    const vp = pages[b.page];
    if (!vp) return null;
    const [x1, y1] = vp.convertToViewportPoint(b.x, b.y) as [number, number];
    const [x2, y2] = vp.convertToViewportPoint(b.x + b.w, b.y + b.h) as [number, number];
    return { l: Math.min(x1, x2), t: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  };
  /** Boxes stay on the page (QA AM-06): a moved box is pushed back inside, a drawn or sized one is cut at the edge. */
  const toPdf = (page: number, l0: number, t0: number, w0: number, h0: number, move = false) => {
    const vp = pages[page]!;
    let l = l0, t = t0, w = w0, h = h0;
    if (move) {
      w = Math.min(w, vp.width); h = Math.min(h, vp.height);
      l = Math.min(Math.max(l, 0), vp.width - w); t = Math.min(Math.max(t, 0), vp.height - h);
    } else {
      const r = Math.min(l + w, vp.width), b = Math.min(t + h, vp.height);
      l = Math.max(l, 0); t = Math.max(t, 0);
      w = Math.max(r - l, 6); h = Math.max(b - t, 6);
      l = Math.min(l, vp.width - w); t = Math.min(t, vp.height - h);
    }
    const [ax, ay] = vp.convertToPdfPoint(l, t) as [number, number];
    const [bx, by] = vp.convertToPdfPoint(l + w, t + h) as [number, number];
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
  };
  const change = (next: Box[]) => { setBoxes(next); setDirty(true); setMessage(null); };
  const update = (id: string, patch: Partial<Box>) => change(boxes.map((b) => (b.id === id ? { ...b, ...patch } : b)));

  const point = (e: React.PointerEvent, page: number) => {
    const r = (e.currentTarget as HTMLElement).closest<HTMLElement>(`[data-page="${page}"]`)!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: React.PointerEvent, page: number, box?: Box, kind: 'move' | 'size' = 'move') => {
    if (!canEdit || e.button !== 0) return;
    // On a phone a finger scrolls the form (QA QM-TXR-05); it draws only with "Draw with a finger" on. Boxes always move.
    if (!box && e.pointerType === 'touch' && !finger) return;
    e.preventDefault();
    e.stopPropagation();
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* a pointer already gone: the drag still works inside the page */ }
    const p = point(e, page);
    drag.current = box ? { kind, page, sx: p.x, sy: p.y, box } : { kind: 'draw', page, sx: p.x, sy: p.y };
    if (box) setSelected(box.id);
  };
  const onMove = (e: React.PointerEvent, page: number) => {
    const d = drag.current;
    if (!d || d.page !== page) return;
    const p = point(e, page);
    if (d.kind === 'draw') setDraft({ page, l: Math.min(d.sx, p.x), t: Math.min(d.sy, p.y), w: Math.abs(p.x - d.sx), h: Math.abs(p.y - d.sy) });
    else if (d.box) {
      const s = screen(d.box)!;
      const dx = p.x - d.sx;
      const dy = p.y - d.sy;
      const r = d.kind === 'move' ? toPdf(page, s.l + dx, s.t + dy, s.w, s.h, true) : toPdf(page, s.l, s.t, Math.max(6, s.w + dx), Math.max(6, s.h + dy));
      setBoxes((all) => all.map((b) => (b.id === d.box!.id ? { ...b, ...r } : b)));
      setDirty(true);
    }
  };
  const onUp = (e: React.PointerEvent, page: number) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.kind !== 'draw') return;
    const p = point(e, page);
    const scale = pages[page]!.scale;
    // A click without a drag makes a box of the usual size.
    let l = Math.min(d.sx, p.x), t = Math.min(d.sy, p.y), w = Math.abs(p.x - d.sx), h = Math.abs(p.y - d.sy);
    if (w < 6 && h < 6) {
      w = (tool === 'check' ? 10 : 140) * scale;
      h = (tool === 'check' ? 10 : 13) * scale;
      t -= h / 2;
    }
    setDraft(null);
    const box: Box = { id: newId(), page, ...toPdf(page, l, t, w, h), type: tool, fills: '' };
    change([...boxes, box]);
    setSelected(box.id);
  };

  const sel = boxes.find((b) => b.id === selected) ?? null;
  const unmatched = boxes.filter((b) => !b.fills).length;
  const counts = useMemo(() => pages.map((_, i) => boxes.filter((b) => b.page === i).length), [pages, boxes]);

  const save = () => startSaving(async () => {
    const r = await saveFormBoxesAction(slug, formId, boxes, version.current);
    setMessage(r.ok ? { ok: true, text: r.message ?? 'Saved.' } : { ok: false, text: r.error });
    if (r.ok) { setDirty(false); if (r.data) version.current = r.data.version; }
  });

  return (
    <div className="flex flex-col gap-3" data-testid="box-editor">
      {canEdit && (
        // One bar of fixed height under the app's header: choosing a box never moves the pages under the pointer.
        <div className="sticky top-16 z-20 flex flex-col gap-2 rounded-lg border border-subtle bg-surface p-3 text-sm shadow-sm" data-testid="box-bar">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">Draw:</span>
            <button type="button" onClick={() => setTool('text')} className={`rounded-md border px-3 py-1 ${tool === 'text' ? 'border-accent bg-accent text-white' : 'border-subtle'}`} data-testid="tool-text">Text box</button>
            <button type="button" onClick={() => setTool('check')} className={`rounded-md border px-3 py-1 ${tool === 'check' ? 'border-accent bg-accent text-white' : 'border-subtle'}`} data-testid="tool-check">Tick box</button>
            <button type="button" onClick={() => setFinger((v) => !v)} aria-pressed={finger} className={`rounded-md border px-3 py-1 ${finger ? 'border-accent bg-accent/15' : 'border-subtle'}`} data-testid="tool-finger"
              title="On a phone or tablet: when on, a finger on the page draws a box; when off, it scrolls.">{finger ? 'Finger draws: on' : 'Finger draws: off'}</button>
            <span className="ml-auto flex items-center gap-2">
              {message && <span role="status" className={message.ok ? 'text-success' : 'text-danger'}>{message.text}</span>}
              <span className="text-fg-3">{boxes.length} boxes{unmatched ? `, ${unmatched} not matched` : ''}</span>
              <button type="button" onClick={save} disabled={saving || !dirty} className="rounded-md bg-accent px-3 py-1.5 font-semibold text-white disabled:opacity-50" data-testid="save-boxes">{saving ? 'Saving…' : dirty ? 'Save the boxes' : 'Saved'}</button>
            </span>
          </div>
          <div className="flex min-h-[3.25rem] flex-wrap items-end gap-3 border-t border-subtle pt-2" data-testid={sel ? 'box-panel' : undefined}>
            {!sel ? (
              <span className="self-center text-fg-3">Drag on a page to draw a box, or click for the usual size. Click a box to choose what it fills with; drag it to move it, its corner to size it.</span>
            ) : (
              <>
                <span className="self-center font-semibold">{sel.type === 'check' ? 'Tick box' : 'Text box'}, page {sel.page + 1}</span>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-fg-3">Fills with</span>
                  <select value={fixedText(sel.fills) !== null ? '__fixed' : sel.fills} onChange={(e) => update(sel.id, { fills: e.target.value === '__fixed' ? `${FIXED_PREFIX}` : e.target.value })}
                    className="w-72 rounded-md border border-subtle bg-surface px-2 py-1" aria-label="What this box fills with" data-testid="box-fills">
                    <option value="">Leave blank (filled by hand)</option>
                    {sel.type === 'text' && <option value="__fixed">The same words every time…</option>}
                    {GROUPS.map((g) => {
                      const keys = FORM_DATA_KEYS.filter((k) => k.group === g && k.type === sel.type);
                      return keys.length ? <optgroup key={g} label={g}>{keys.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</optgroup> : null;
                    })}
                  </select>
                </label>
                {fixedText(sel.fills) !== null && (
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-fg-3">The words</span>
                    <input value={fixedText(sel.fills) ?? ''} maxLength={200} onChange={(e) => update(sel.id, { fills: `${FIXED_PREFIX}${e.target.value.replace(/[\r\n]/g, ' ')}` })}
                      className="w-64 rounded-md border border-subtle bg-surface px-2 py-1" placeholder="10% of each month's rent" data-testid="box-fixed" />
                  </label>
                )}
                <button type="button" className="rounded-md border border-subtle px-3 py-1" data-testid="box-every-page"
                  onClick={() => change([...boxes, ...pages.map((_, i) => i).filter((i) => i !== sel.page).map((page) => ({ ...sel, id: newId(), page }))])}>
                  Copy to every page
                </button>
                <button type="button" className="rounded-md border border-subtle px-3 py-1" onClick={() => setSelected(null)}>Done</button>
                <button type="button" className="rounded-md border border-danger px-3 py-1 text-danger" data-testid="box-delete" onClick={() => { change(boxes.filter((b) => b.id !== sel.id)); setSelected(null); }}>Delete</button>
              </>
            )}
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-danger">{error}</p>}
      <div ref={wrap} className="flex flex-col items-center gap-4 overflow-x-auto rounded-lg bg-surface-2 p-3">
        {!pages.length && !error && <p className="p-8 text-fg-3">Loading the form…</p>}
        {pages.map((vp, i) => (
          <div key={i} className="flex flex-col gap-1">
            <span className="text-xs text-fg-3">Page {i + 1} of {pages.length}{counts[i] ? ` · ${counts[i]} boxes` : ''}</span>
            <div data-page={i} className={`relative bg-white shadow ${canEdit ? 'cursor-crosshair' : ''}`} style={{ width: vp.width, height: vp.height, touchAction: canEdit && finger ? 'none' : 'pan-x pan-y pinch-zoom' }}
              onPointerDown={(e) => onDown(e, i)} onPointerMove={(e) => onMove(e, i)} onPointerUp={(e) => onUp(e, i)}>
              <canvas ref={(el) => { canvases.current[i] = el; }} style={{ width: vp.width, height: vp.height }} className="pointer-events-none absolute inset-0" />
              {boxes.filter((b) => b.page === i).map((b) => {
                const s = screen(b);
                if (!s) return null;
                return (
                  <div key={b.id} data-testid="placed-box" title={label(b.fills) || 'Not matched'}
                    className={`absolute overflow-hidden border text-[10px] leading-none ${b.id === selected ? 'border-accent bg-accent/25' : b.fills ? 'border-accent/70 bg-accent/10' : 'border-warning bg-warning/20'} ${canEdit ? 'cursor-move' : ''}`}
                    style={{ left: s.l, top: s.t, width: s.w, height: s.h, touchAction: canEdit ? 'none' : undefined }}
                    onPointerDown={(e) => onDown(e, i, b)} onPointerMove={(e) => onMove(e, i)} onPointerUp={(e) => onUp(e, i)}>
                    <span className="pointer-events-none block truncate px-0.5 pt-px text-fg-1">{b.type === 'check' ? (b.fills ? '✓' : '?') : label(b.fills) || 'Not matched'}</span>
                    {canEdit && b.id === selected && <span className="absolute bottom-0 right-0 h-2 w-2 cursor-se-resize bg-accent" onPointerDown={(e) => onDown(e, i, b, 'size')} />}
                  </div>
                );
              })}
              {draft && draft.page === i && <div className="pointer-events-none absolute border border-dashed border-accent bg-accent/10" style={{ left: draft.l, top: draft.t, width: draft.w, height: draft.h }} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
