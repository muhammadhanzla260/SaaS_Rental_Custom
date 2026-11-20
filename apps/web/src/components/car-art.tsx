import { CATALOG_MAKES, findCatalogModel } from '@rental/cars';
import { cx } from '@/components/kit';
import { fileUrl } from '@/lib/urls';

/**
 * A car's picture: its cover photo, else its model's photo, else a drawing of its body type painted in its
 * colour. Every car always has a picture; real photos replace the drawing as soon as one is uploaded.
 * (Manufacturer and stock photos are copyrighted, so nothing is copied from the web.)
 */

type Shape = 'sedan' | 'hatchback' | 'suv' | 'coupe' | 'convertible' | 'pickup' | 'van' | 'wagon';

const SHAPES: Record<Shape, { body: string; glass: string[]; wheels: [number, number]; r: number; y: number; extra?: string }> = {
  sedan: {
    body: 'M14 70 Q12 58 24 54 L64 50 L90 30 Q96 27 104 27 L148 27 Q156 27 162 31 L186 50 L216 54 Q228 56 228 66 L228 72 Q228 78 222 78 L20 78 Q14 78 14 72 Z',
    glass: ['M70 50 L92 33 Q96 31 102 31 L124 31 L124 50 Z', 'M130 31 L148 31 Q154 31 158 34 L178 50 L130 50 Z'],
    wheels: [62, 182], r: 14, y: 78,
  },
  hatchback: {
    body: 'M18 70 Q16 58 28 54 L66 50 L92 30 Q98 27 106 27 L170 27 Q182 27 188 36 L200 52 L214 54 Q224 56 224 66 L224 72 Q224 78 218 78 L24 78 Q18 78 18 72 Z',
    glass: ['M72 50 L94 33 Q98 31 104 31 L126 31 L126 50 Z', 'M132 31 L170 31 Q178 31 182 38 L192 50 L132 50 Z'],
    wheels: [64, 180], r: 14, y: 78,
  },
  suv: {
    body: 'M14 72 L14 50 Q14 44 22 42 L58 38 L78 18 Q82 15 90 15 L196 15 Q206 15 210 22 L222 40 Q228 44 228 52 L228 72 Q228 80 220 80 L22 80 Q14 80 14 72 Z',
    glass: ['M64 38 L82 20 Q85 19 90 19 L136 19 L136 38 Z', 'M142 19 L196 19 Q202 19 205 24 L214 38 L142 38 Z'],
    wheels: [62, 184], r: 16, y: 80,
  },
  coupe: {
    body: 'M10 72 Q10 62 22 58 L70 52 L104 34 Q112 31 124 31 L150 31 Q160 31 168 37 L190 54 L220 58 Q232 60 232 68 L232 72 Q232 78 226 78 L16 78 Q10 78 10 72 Z',
    glass: ['M80 52 L108 37 Q114 35 122 35 L140 35 L140 52 Z', 'M146 35 L150 35 Q158 35 164 40 L180 52 L146 52 Z'],
    wheels: [60, 186], r: 14, y: 78,
  },
  convertible: {
    body: 'M10 72 Q10 62 22 58 L84 54 L116 52 L190 52 L220 58 Q232 60 232 68 L232 72 Q232 78 226 78 L16 78 Q10 78 10 72 Z',
    glass: ['M98 53 L114 38 L120 38 L108 53 Z'],
    wheels: [60, 186], r: 14, y: 78,
    extra: 'M126 52 Q140 44 158 52',
  },
  pickup: {
    body: 'M12 72 L12 54 Q12 48 20 46 L56 44 L74 22 Q78 18 86 18 L124 18 Q130 18 132 24 L136 44 L226 44 Q230 44 230 50 L230 72 Q230 80 222 80 L20 80 Q12 80 12 72 Z',
    glass: ['M62 44 L78 24 Q81 22 86 22 L104 22 L104 44 Z', 'M110 22 L122 22 Q127 22 128 27 L131 44 L110 44 Z'],
    wheels: [60, 190], r: 16, y: 80,
    extra: 'M140 49 L226 49',
  },
  van: {
    body: 'M12 74 L12 46 Q12 38 20 34 L40 16 Q46 12 56 12 L214 12 Q228 12 228 26 L228 74 Q228 80 222 80 L18 80 Q12 80 12 74 Z',
    glass: ['M24 40 L44 20 Q48 17 56 17 L72 17 L72 40 Z', 'M80 17 L120 17 L120 40 L80 40 Z', 'M126 17 L166 17 L166 40 L126 40 Z', 'M172 17 L214 17 Q220 17 220 23 L220 40 L172 40 Z'],
    wheels: [56, 192], r: 16, y: 80,
  },
  wagon: {
    body: 'M14 70 Q12 58 24 54 L64 50 L90 30 Q96 27 104 27 L196 27 Q206 27 210 34 L216 54 Q228 56 228 66 L228 72 Q228 78 222 78 L20 78 Q14 78 14 72 Z',
    glass: ['M70 50 L92 33 Q96 31 102 31 L124 31 L124 50 Z', 'M130 31 L194 31 Q202 31 205 37 L208 50 L130 50 Z'],
    wheels: [62, 186], r: 14, y: 78,
  },
};

const COLOURS: [RegExp, string][] = [
  [/white|pearl|ivory/i, '#f3f4f6'], [/black|onyx/i, '#1f2933'], [/silver/i, '#b8bec6'], [/grey|gray|graphite|gunmetal/i, '#6b7280'],
  [/red|maroon|burgundy|crimson/i, '#c0262d'], [/blue|navy/i, '#2c4fe0'], [/green|teal/i, '#1f7a4d'], [/yellow/i, '#f2c230'],
  [/orange/i, '#ea7a1e'], [/brown|bronze|copper/i, '#7a4b2a'], [/gold|champagne/i, '#c9a54b'], [/beige|sand|cream/i, '#d8c7a5'], [/purple|violet/i, '#6d3fd1'],
];
export const paintOf = (colour: string | null | undefined) => COLOURS.find(([re]) => re.test(colour ?? ''))?.[1] ?? '#7c8796';

const BODY_TO_SHAPE: Record<string, Shape> = {
  sedan: 'sedan', hatchback: 'hatchback', suv: 'suv', crossover: 'suv', coupe: 'coupe', convertible: 'convertible',
  pickup: 'pickup', truck: 'pickup', van: 'van', minivan: 'van', bus: 'van', wagon: 'wagon',
};
const CLASS_TO_SHAPE: Record<string, Shape> = {
  ECON: 'hatchback', COMP: 'sedan', MID: 'sedan', STD: 'sedan', FULL: 'sedan', PREM: 'sedan', LUX: 'sedan', CSUV: 'suv', MSUV: 'suv', FSUV: 'suv',
  PSUV: 'suv', LSUV: 'suv', SUV: 'suv', '4X4': 'suv', MINI: 'van', VAN: 'van', PICK: 'pickup', EV: 'sedan', CONV: 'convertible', SPORT: 'coupe', EXOTIC: 'coupe', ULUX: 'sedan',
};

/** The drawing to use: the car's body type, else its catalog model's, else its class's. */
export function shapeFor(o: { body?: string | null; make?: string | null; model?: string | null; classCode?: string | null; example?: string | null }): Shape {
  if (o.body && BODY_TO_SHAPE[o.body]) return BODY_TO_SHAPE[o.body]!;
  const hit = o.make && o.model ? findCatalogModel(o.make, o.model) : null;
  if (hit) return BODY_TO_SHAPE[hit.body] ?? 'sedan';
  // A class: its example car ("Toyota RAV4 or similar", "Range Rover Sport").
  if (o.example) {
    const ex = o.example.replace(/\s+or similar$/i, '').trim();
    const make = CATALOG_MAKES.find((m) => ex.toLowerCase().startsWith(`${m.toLowerCase()} `));
    const m = make ? findCatalogModel(make, ex.slice(make.length + 1)) : findCatalogModel('Land Rover', ex);
    if (m) return BODY_TO_SHAPE[m.body] ?? 'sedan';
  }
  return (o.classCode && CLASS_TO_SHAPE[o.classCode.toUpperCase()]) || 'sedan';
}

export function CarArt({ shape, colour, className, title }: { shape: Shape; colour?: string | null; className?: string; title?: string }) {
  const s = SHAPES[shape];
  const paint = paintOf(colour);
  const light = /^#f|^#e|^#d/i.test(paint);
  return (
    <svg viewBox="0 0 242 100" className={className} role="img" aria-label={title ?? `${shape} illustration`}>
      <ellipse cx="121" cy={s.y + 6} rx="108" ry="5" fill="currentColor" opacity="0.12" />
      <path d={s.body} fill={paint} stroke={light ? '#9aa3af' : 'rgb(0 0 0 / 0.25)'} strokeWidth="1.2" />
      {s.glass.map((g) => <path key={g} d={g} fill="#cfe3f1" stroke="rgb(0 0 0 / 0.18)" strokeWidth="0.8" />)}
      {s.extra && <path d={s.extra} fill="none" stroke="rgb(0 0 0 / 0.3)" strokeWidth="1.5" />}
      <rect x={shape === 'van' ? 222 : 218} y={shape === 'suv' || shape === 'pickup' ? 50 : shape === 'van' ? 48 : 58} width="8" height="4" rx="2" fill="#fde68a" />
      <rect x={shape === 'van' ? 12 : 14} y={shape === 'suv' || shape === 'pickup' ? 50 : shape === 'van' ? 48 : 60} width="6" height="4" rx="2" fill="#ef4444" />
      {s.wheels.map((cx) => (
        <g key={cx}>
          <circle cx={cx} cy={s.y} r={s.r} fill="#1f2937" />
          <circle cx={cx} cy={s.y} r={s.r * 0.55} fill="#d1d5db" />
          <circle cx={cx} cy={s.y} r={s.r * 0.18} fill="#6b7280" />
        </g>
      ))}
    </svg>
  );
}

/** The picture of a car (or a class), sized by `className`. */
export function CarPicture({
  tenantId, photos, modelPhoto, body, make, model, classCode, example, colour, alt, className,
}: {
  example?: string | null;
  tenantId: string; photos?: string[] | null; modelPhoto?: string | null; body?: string | null; make?: string | null; model?: string | null;
  classCode?: string | null; colour?: string | null; alt: string; className?: string;
}) {
  const photo = photos?.[0] ?? modelPhoto ?? null;
  return (
    <span className={cx('grid shrink-0 place-items-center overflow-hidden rounded-[10px] bg-sunken text-fg', className)}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={fileUrl(tenantId, photo)!} alt={alt} loading="lazy" className="size-full object-cover" />
      ) : (
        <CarArt shape={shapeFor({ body, make, model, classCode, example })} colour={colour} className="h-[88%] w-auto max-w-[94%]" title={alt} />
      )}
    </span>
  );
}
