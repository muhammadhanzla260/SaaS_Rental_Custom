'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Draw a signature with a finger, stylus or mouse. Reports a PNG data URL once something is drawn
 * (null when cleared). Keyboard users get a typed alternative from the form around it.
 */
export function SignaturePad({ onChange, label = 'Sign here' }: { onChange: (png: string | null) => void; label?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const strokes = useRef(0);
  const [empty, setEmpty] = useState(true);

  // Size the drawing surface to its box. Called before drawing too: inside a dialog the canvas has no
  // size when it mounts (the dialog opens after its children), which would leave an empty signature.
  const fit = () => {
    const c = canvas.current;
    if (!c) return; // unmounted (the page moved on)
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(c.offsetWidth * ratio);
    const h = Math.round(c.offsetHeight * ratio);
    if (!w || !h || (c.width === w && c.height === h)) return;
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111827';
  };
  useEffect(() => {
    fit();
    const ro = new ResizeObserver(() => { if (strokes.current === 0) fit(); });
    if (canvas.current) ro.observe(canvas.current);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative rounded-[var(--radius-control)] border border-strong bg-white">
        <canvas
          ref={canvas}
          data-testid="signature-pad"
          aria-label={label}
          role="img"
          className="h-40 w-full touch-none"
          onPointerDown={(e) => {
            if (strokes.current === 0) fit();
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = true;
            const p = point(e);
            const ctx = canvas.current!.getContext('2d')!;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x + 0.1, p.y + 0.1);
            ctx.stroke();
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            const p = point(e);
            const ctx = canvas.current!.getContext('2d')!;
            ctx.lineTo(p.x, p.y);
            ctx.stroke();
          }}
          onPointerUp={() => {
            if (!drawing.current) return;
            drawing.current = false;
            strokes.current++;
            setEmpty(false);
            onChange(canvas.current!.toDataURL('image/png'));
          }}
        />
        {empty && <span className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-fg-3">{label}</span>}
        <span className="pointer-events-none absolute inset-x-6 bottom-8 border-b border-dashed border-subtle" aria-hidden />
      </div>
      <button
        type="button"
        className="self-end text-[13px] font-semibold text-accent-text hover:underline"
        onClick={() => {
          const c = canvas.current!;
          c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
          strokes.current = 0;
          setEmpty(true);
          onChange(null);
        }}
      >
        Clear
      </button>
    </div>
  );
}

