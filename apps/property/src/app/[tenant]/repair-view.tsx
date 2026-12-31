import { Check } from 'lucide-react';

/** Photos as tappable pictures. `href` gives the address of one photo. */
export function PhotoGrid({ photos, href, label }: { photos: { id: string; title: string }[]; href: (id: string) => string; label: string }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label={label}>
      {photos.map((p) => (
        <li key={p.id}>
          <a href={href(p.id)} target="_blank" rel="noopener" className="block aspect-[4/3] overflow-hidden rounded-xl border border-subtle bg-surface-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={href(p.id)} alt={p.title} loading="lazy" className="size-full object-cover" />
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Where a repair stands, as a short list of steps. */
export function RepairSteps({ steps }: { steps: { label: string; done: boolean; note?: string | null }[] }) {
  const next = steps.findIndex((s) => !s.done);
  return (
    <ol className="flex flex-col gap-3 text-sm" data-testid="repair-steps">
      {steps.map((s, i) => (
        <li key={s.label} className="flex items-start gap-3" aria-current={i === next ? 'step' : undefined}>
          <span className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border-2 text-xs font-semibold ${s.done ? 'border-success text-success' : i === next ? 'border-accent text-accent-text' : 'border-subtle text-fg-3'}`}>
            {s.done ? <Check className="size-3.5" aria-label="Done" /> : i + 1}
          </span>
          <span className={s.done || i === next ? 'font-semibold' : 'text-fg-3'}>{s.label}{s.note && <span className="block font-normal text-fg-3">{s.note}</span>}</span>
        </li>
      ))}
    </ol>
  );
}

/** Dated news, newest last. `when` formats the time where the home is. */
export function RepairNews({ events, when }: { events: { id: string; body: string; at: string }[]; when: (at: string) => string }) {
  return (
    <ol className="flex flex-col gap-3 text-sm">
      {events.map((e) => <li key={e.id} className="border-s-2 border-subtle ps-3"><p>{e.body}</p><p className="text-xs text-fg-3">{when(e.at)}</p></li>)}
    </ol>
  );
}
