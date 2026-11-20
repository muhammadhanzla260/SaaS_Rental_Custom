import Link from 'next/link';

export const PAGE_SIZE = 50;

/** ?page=N from the address (1-based), clamped. */
export function pageOf(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? '1', 10);
  return Number.isFinite(n) && n >= 1 && n <= 10_000 ? n : 1;
}

/**
 * Previous / next under a long list: lists send 50 rows at a time instead of hundreds (QA AC-07).
 * `params` are the current query values to keep (filters, search).
 */
export function Pager({ path, params, page, hasNext }: { path: string; params: Record<string, string | undefined>; page: number; hasNext: boolean }) {
  if (page === 1 && !hasNext) return null;
  const href = (p: number) => {
    const q = new URLSearchParams(Object.entries({ ...params, page: p > 1 ? String(p) : undefined }).filter((e): e is [string, string] => !!e[1]));
    const s = q.toString();
    return s ? `${path}?${s}` : path;
  };
  const cls = 'inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-subtle px-4 text-sm font-semibold text-fg hover:bg-sunken';
  return (
    <nav aria-label="Pages" className="mx-auto flex w-full max-w-[1400px] items-center justify-between gap-3 px-[var(--gutter)] py-4" data-testid="pager">
      {page > 1 ? <Link href={href(page - 1)} className={cls}>← Previous</Link> : <span />}
      <span className="text-sm text-fg-2">Page {page}</span>
      {hasNext ? <Link href={href(page + 1)} className={cls}>Next →</Link> : <span />}
    </nav>
  );
}
