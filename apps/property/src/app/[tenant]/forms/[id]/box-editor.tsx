'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { FIXED_PREFIX, FORM_DATA_KEYS, fixedText, type FormKind } from '@rental/property';
import { saveFormBoxesAction } from '@/server/actions/forms';

/** A box on the page, in PDF points from the bottom left of its page. */
type Box = { id: string; page: number; x: number; y: number; w: number; h: number; type: 'text' | 'check'; fills: string };
type Viewport = { width: number; height: number; scale: number; convertToPdfPoint: (x: number, y: number) => number[]; convertToViewportPoint: (x: number, y: number) => number[] };
type PdfPage = { getViewport: (o: { scale: number }) => Viewport; render: (o: { canvas: HTMLCanvasElement; viewport: Viewport }) => { promise: Promise<void> } };
type PdfDoc = { numPages: number; getPage: (n: number) => Promise<PdfPage> };

const GROUPS = [...new Set(FORM_DATA_KEYS.map((k) => k.group))];
/** Details a kind of form never holds are left out of “Fills with” (QA DR-04): no applicant on a lease, no tenant on an owner agreement. */
const HIDDEN_GROUPS: Partial<Record<FormKind, string[]>> = {
  lease: ['Applicant'], addendum: ['Applicant'], notice: ['Applicant'],
  application: ['Owner'], owner_agreement: ['Applicant', 'Tenant'],
};
const ZOOMS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const btn = 'inline-flex min-h-11 items-center justify-center rounded-md border px-3';
const newId = () => Math.random().toString(36).slice(2, 10);
const label = (fills: string) => (fixedText(fills) !== null ? `“${fixedText(fills)}”` : FORM_DATA_KEYS.find((k) => k.key === fills)?.label ?? '');

/**
 * Draw boxes on a flat PDF (zipForm exports have no fill-in fields): drag on a page to draw one, then choose what
 * it fills with. Saved boxes fill every copy, and the signatures, dates and initials when people sign.
 */
export function BoxEditor({ slug, formId, kind, initial, canEdit, version: startVersion }: { slug: string; formId: string; kind: FormKind; initial: Box[]; canEdit: boolean; version: string }) {
  const [boxes, setBoxes] = useState<Box[]>(initial);
  const version = useRef(startVersion);
  const [selected, setSelected] = useState<string | null>(null);
  const [finger, setFinger] = useState(false);
  const [tool, setTool] = useState<'text' | 'check'>('text');
  const [pages, setPages] = useState<Viewport[]>([]);
  const [zoom, setZoom] = useState(1);
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, startSaving] = useTransition();
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: 'draw' | 'move' | 'size'; page: number; sx: number; sy: number; box?: Box } | null>(null);
  const [draft, setDraft] = useState<{ page: number; l: number; t: number; w: number; h: number } | null>(null);

  // Load the PDF with pdf.js once.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        const loaded = await pdfjs.getDocument({ url: `/${slug}/forms/${formId}/blank` }).promise;
        if (!cancelled) setDoc(loaded as unknown as PdfDoc);
      } catch {
        if (!cancelled) setError('The form could not be shown. Reload the page; if it keeps failing, upload the PDF again.');
      }
    })();
    return () => { cancelled = true; };
  }, [slug, formId]);

  // Show its pages at the width of the screen times the zoom (QA DR-01: a phone gets the page at full width and can zoom in).
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    (async () => {
      try {
        const el = wrap.current;
        const pad = el ? parseFloat(getComputedStyle(el).paddingLeft) + parseFloat(getComputedStyle(el).paddingRight) : 24;
        const fit = Math.min(900, Math.max(240, (el?.clientWidth ?? 900) - pad));
        const views: Viewport[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          const base = page.getViewport({ scale: 1 });
          views.push(page.getViewport({ scale: (fit * zoom) / base.width }));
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
            await page.render({ canvas, viewport: page.getViewport({ scale: vp.scale * ratio }) }).promise.catch(() => undefined);
          }
        });
      } catch {
        if (!cancelled) setError('The form could not be shown. Reload the page; if it keeps failing, upload the PDF again.');
      }
    })();
    return () => { cancelled = true; };
  }, [doc, zoom]);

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

  const focusBox = (id: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-box="${id}"]`)?.focus());
  /** A box of the usual size near the top of a page, for the keyboard and for anyone who would rather not drag (QA DR-01). */
  const addBox = () => {
    const page = sel?.page ?? 0;
    const vp = pages[page];
    if (!vp) return;
    const w = (tool === 'check' ? 10 : 140) * vp.scale, h = (tool === 'check' ? 10 : 13) * vp.scale;
    const box: Box = { id: newId(), page, ...toPdf(page, vp.width * 0.1, vp.height * 0.1, w, h), type: tool, fills: '' };
    change([...boxes, box]);
    setSelected(box.id);
    focusBox(box.id);
  };
  /** Keys on a box: Enter picks it, arrows move it (Shift: further), Alt+arrows size it, Delete removes it, Escape lets go. */
  const onKey = (e: React.KeyboardEvent, b: Box) => {
    if (!canEdit) return;
    const step = e.shiftKey ? 10 : 1;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const arrow = arrows[e.key];
    if (arrow) {
      e.preventDefault();
      const s = screen(b);
      if (!s) return;
      const [dx, dy] = arrow;
      const r = e.altKey ? toPdf(b.page, s.l, s.t, Math.max(6, s.w + dx), Math.max(6, s.h + dy)) : toPdf(b.page, s.l + dx, s.t + dy, s.w, s.h, true);
      setSelected(b.id);
      update(b.id, r);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSelected(b.id);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      change(boxes.filter((x) => x.id !== b.id));
      setSelected(null);
    } else if (e.key === 'Escape') {
      setSelected(null);
    }
  };

  const sel = boxes.find((b) => b.id === selected) ?? null;
  const hidden = HIDDEN_GROUPS[kind] ?? [];
  const unmatched = boxes.filter((b) => !b.fills).length;
  const counts = useMemo(() => pages.map((_, i) => boxes.filter((b) => b.page === i).length), [pages, boxes]);

  const save = () => startSaving(async () => {
    const r = await saveFormBoxesAction(slug, formId, boxes, version.current);
    setMessage(r.ok ? { ok: true, text: r.message ?? 'Saved.' } : { ok: false, text: r.error });
    if (r.ok) { setDirty(false); if (r.data) version.current = r.data.version; }
  });

  return (
    <div className="flex flex-col gap-3" data-testid="box-editor">
      {canEdit && <p className="rounded-md bg-surface-2 px-3 py-2 text-sm text-fg-2 sm:hidden" data-testid="box-phone-note">Boxes are easiest to place on a computer. On a phone: zoom in, tap “Add a box”, then drag it into place.</p>}
      {canEdit && (
        // One bar of fixed height under the app's header: choosing a box never moves the pages under the pointer (QA DR-05).
        <div className="sticky top-16 z-20 flex flex-col gap-2 rounded-lg border border-subtle bg-surface p-2 text-sm shadow-sm sm:p-3" data-testid="box-bar">
          <div className="flex flex-wrap items-center gap-2">
            <span className="sr-only sm:not-sr-only sm:font-semibold">Draw:</span>
            <button type="button" onClick={() => setTool('text')} aria-pressed={tool === 'text'} className={`${btn} ${tool === 'text' ? 'border-accent bg-accent text-white' : 'border-subtle'}`} data-testid="tool-text">Text box</button>
            <button type="button" onClick={() => setTool('check')} aria-pressed={tool === 'check'} className={`${btn} ${tool === 'check' ? 'border-accent bg-accent text-white' : 'border-subtle'}`} data-testid="tool-check"
              title="A tick box is ticked when its detail is yes (for example “Pets allowed”), or always when it fills with “Always ticked”.">Tick box</button>
            <button type="button" onClick={addBox} disabled={!pages.length} className={`${btn} border-subtle`} data-testid="box-add">Add a box</button>
            <button type="button" onClick={() => setFinger((v) => !v)} aria-pressed={finger} className={`${btn} ${finger ? 'border-accent bg-accent/15' : 'border-subtle'}`} data-testid="tool-finger"
              title="On a phone or tablet: when on, a finger on the page draws a box; when off, it scrolls.">{finger ? 'Finger draws: on' : 'Finger draws: off'}</button>
            <span className="flex items-center gap-1" role="group" aria-label="Zoom">
              <button type="button" className={`${btn} w-11 border-subtle px-0`} aria-label="Zoom out" disabled={zoom <= ZOOMS[0]!} onClick={() => setZoom((z) => ZOOMS[Math.max(0, ZOOMS.indexOf(z) - 1)]!)} data-testid="zoom-out">−</button>
              <span className="w-12 text-center tabular-nums" aria-live="polite">{Math.round(zoom * 100)}%</span>
              <button type="button" className={`${btn} w-11 border-subtle px-0`} aria-label="Zoom in" disabled={zoom >= ZOOMS[ZOOMS.length - 1]!} onClick={() => setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + 1)]!)} data-testid="zoom-in">+</button>
            </span>
            <span className="ml-auto flex items-center gap-2">
              {message && <span role="status" className={message.ok ? 'text-success' : 'text-danger'}>{message.text}</span>}
              <span className="text-fg-3" data-testid="box-count" aria-live="polite">{boxes.length} {boxes.length === 1 ? 'box' : 'boxes'}{unmatched ? `, ${unmatched} with no content yet` : ''}</span>
              <button type="button" onClick={save} disabled={saving || !dirty} className="inline-flex min-h-11 items-center rounded-md bg-accent px-3 font-semibold text-white disabled:opacity-50" data-testid="save-boxes">{saving ? 'Saving…' : dirty ? 'Save the boxes' : 'Saved'}</button>
            </span>
          </div>
          {/* On a phone the chosen box's settings open as a sheet at the bottom; on a computer they sit in the bar, in a row of fixed height. */}
          <div className={`${sel ? 'fixed inset-x-0 bottom-0 z-30 max-h-[55vh] overflow-y-auto rounded-t-xl border-t border-subtle bg-surface p-3 shadow-lg' : 'hidden sm:flex'} flex-wrap items-end gap-3 sm:static sm:z-auto sm:flex sm:min-h-[4.5rem] sm:rounded-none sm:border-t sm:p-0 sm:pt-2 sm:shadow-none`} data-testid={sel ? 'box-panel' : undefined}>
            {!sel ? (
              <span className="self-center text-fg-3">Drag on a page to draw a box, or click for the usual size. Click a box to choose what it fills with; drag it to move it, its corner to size it. With the keyboard: Tab to a box, arrows move it, Alt+arrows size it, Delete removes it.</span>
            ) : (
              <>
                <span className="self-center font-semibold">{sel.type === 'check' ? 'Tick box' : 'Text box'}, page {sel.page + 1}</span>
                <label className="flex w-full flex-col gap-1 sm:w-auto">
                  <span className="text-xs text-fg-3">Fills with</span>
                  <select value={fixedText(sel.fills) !== null ? '__fixed' : sel.fills} onChange={(e) => update(sel.id, { fills: e.target.value === '__fixed' ? `${FIXED_PREFIX}` : e.target.value })}
                    className="min-h-11 w-full rounded-md border border-subtle bg-surface px-2 sm:w-72" aria-label="What this box fills with" data-testid="box-fills">
                    <option value="">Leave blank (filled by hand)</option>
                    {sel.type === 'text' && <option value="__fixed">Fixed text I type…</option>}
                    {GROUPS.map((g) => {
                      const keys = FORM_DATA_KEYS.filter((k) => k.group === g && k.type === sel.type && (!hidden.includes(g) || k.key === sel.fills));
                      return keys.length ? <optgroup key={g} label={g}>{keys.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</optgroup> : null;
                    })}
                  </select>
                </label>
                {sel.type === 'check' && <span className="w-full text-xs text-fg-3 sm:w-auto sm:max-w-56">Ticked when the detail is yes, or always with “Always ticked”. Otherwise left empty.</span>}
                {fixedText(sel.fills) !== null && (
                  <label className="flex w-full flex-col gap-1 sm:w-auto">
                    <span className="text-xs text-fg-3">The text</span>
                    <input value={fixedText(sel.fills) ?? ''} maxLength={200} onChange={(e) => update(sel.id, { fills: `${FIXED_PREFIX}${e.target.value.replace(/[\r\n]/g, ' ')}` })}
                      className="min-h-11 w-full rounded-md border border-subtle bg-surface px-2 sm:w-64" placeholder="10% of each month's rent" data-testid="box-fixed" />
                  </label>
                )}
                <button type="button" className={`${btn} border-subtle`} data-testid="box-every-page"
                  onClick={() => change([...boxes, ...pages.map((_, i) => i).filter((i) => i !== sel.page).map((page) => ({ ...sel, id: newId(), page }))])}>
                  Copy to every page
                </button>
                <button type="button" className={`${btn} border-subtle`} onClick={() => { const id = sel.id; setSelected(null); focusBox(id); }}>Done</button>
                <button type="button" className={`${btn} border-danger text-danger`} data-testid="box-delete" onClick={() => { change(boxes.filter((b) => b.id !== sel.id)); setSelected(null); }}>Delete</button>
              </>
            )}
          </div>
        </div>
      )}

      {!canEdit && (
        <div className="flex items-center gap-1 self-end" role="group" aria-label="Zoom">
          <button type="button" className={`${btn} w-11 border-subtle px-0`} aria-label="Zoom out" disabled={zoom <= ZOOMS[0]!} onClick={() => setZoom((z) => ZOOMS[Math.max(0, ZOOMS.indexOf(z) - 1)]!)}>−</button>
          <span className="w-12 text-center text-sm tabular-nums" aria-live="polite">{Math.round(zoom * 100)}%</span>
          <button type="button" className={`${btn} w-11 border-subtle px-0`} aria-label="Zoom in" disabled={zoom >= ZOOMS[ZOOMS.length - 1]!} onClick={() => setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + 1)]!)}>+</button>
        </div>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div ref={wrap} className={`-mx-4 flex flex-col gap-4 overflow-x-auto bg-surface-2 p-1 sm:mx-0 sm:rounded-lg sm:p-3 ${zoom > 1 ? 'items-start' : 'items-center'} ${sel ? 'pb-64 sm:pb-3' : ''}`}>
        {!pages.length && !error && <p className="p-8 text-fg-3">Loading the form…</p>}
        {pages.map((vp, i) => (
          <div key={i} className="flex flex-col gap-1">
            <span className="text-xs text-fg-3">Page {i + 1} of {pages.length}{counts[i] ? ` · ${counts[i]} ${counts[i] === 1 ? 'box' : 'boxes'}` : ''}</span>
            <div data-page={i} className={`relative bg-white shadow ${canEdit ? 'cursor-crosshair' : ''}`} style={{ width: vp.width, height: vp.height, touchAction: canEdit && finger ? 'none' : 'pan-x pan-y pinch-zoom' }}
              onPointerDown={(e) => onDown(e, i)} onPointerMove={(e) => onMove(e, i)} onPointerUp={(e) => onUp(e, i)}>
              <canvas ref={(el) => { canvases.current[i] = el; }} style={{ width: vp.width, height: vp.height }} className="pointer-events-none absolute inset-0" />
              {boxes.filter((b) => b.page === i).map((b) => {
                const s = screen(b);
                if (!s) return null;
                return (
                  <div key={b.id} data-testid="placed-box" data-box={b.id} title={label(b.fills) || 'No content yet'}
                    tabIndex={canEdit ? 0 : undefined} role={canEdit ? 'button' : undefined} aria-pressed={canEdit ? b.id === selected : undefined}
                    aria-label={`${b.type === 'check' ? 'Tick box' : 'Text box'} on page ${i + 1}: ${label(b.fills) || 'no content yet'}`}
                    onKeyDown={(e) => onKey(e, b)}
                    className={`absolute border text-[10px] leading-none outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 before:absolute before:-inset-2 before:content-[''] ${s.w >= 24 && s.h >= 24 ? 'before:hidden' : ''} ${b.id === selected ? 'border-accent bg-accent/25' : b.fills ? 'border-accent/70 bg-accent/10' : 'border-warning bg-warning/20'} ${canEdit ? 'cursor-move' : ''}`}
                    style={{ left: s.l, top: s.t, width: s.w, height: s.h, touchAction: canEdit ? 'none' : undefined }}
                    onPointerDown={(e) => onDown(e, i, b)} onPointerMove={(e) => onMove(e, i)} onPointerUp={(e) => onUp(e, i)}>
                    <span className="pointer-events-none block max-w-full truncate overflow-hidden px-0.5 pt-px text-fg-1">{b.type === 'check' ? (b.fills ? '✓' : '?') : label(b.fills) || 'No content yet'}</span>
                    {canEdit && b.id === selected && <span className="absolute -bottom-1 -right-1 z-10 h-3 w-3 cursor-se-resize rounded-sm bg-accent before:absolute before:-inset-2 before:content-['']" onPointerDown={(e) => onDown(e, i, b, 'size')} />}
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
