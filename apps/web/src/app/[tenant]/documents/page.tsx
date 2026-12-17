import Link from 'next/link';
import { notFound } from 'next/navigation';
import { listBookingDocuments } from '@rental/cars/server';
import { format, money, taxWords } from '@rental/kernel';
import { Card, EmptyState, Input, PageTitle, Pill } from '@rental/ui';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';

export const metadata = { title: 'Invoices & receipts' };

const KINDS = [
  { value: '', label: 'All' },
  { value: 'tax_invoice', label: 'Invoices' },
  { value: 'credit_note', label: 'Credit notes' },
  { value: 'receipt', label: 'Receipts' },
] as const;
const KIND_LABEL = { tax_invoice: 'Invoice', credit_note: 'Credit note', receipt: 'Receipt' } as const;
const KIND_TONE = { tax_invoice: 'info', credit_note: 'warning', receipt: 'success' } as const;

/** Every tax invoice, credit note and receipt issued on car bookings (they never change once issued). */
export default async function DocumentsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ kind?: string; q?: string; before?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.view');
  if (!ctx.tenant.verticals.includes('cars')) notFound();
  const kind = KINDS.some((k) => k.value && k.value === sp.kind) ? (sp.kind as 'tax_invoice' | 'credit_note' | 'receipt') : undefined;
  const before = sp.before && !Number.isNaN(Date.parse(sp.before)) ? new Date(sp.before) : undefined;
  const q = sp.q?.slice(0, 60) ?? '';
  const rows = await listBookingDocuments(db, ctx.tenant.id, { kind, q, before, limit: 50 });
  const fm = (n: number, c: string) => format(money(n, c), ctx.tenant.locale);
  const when = (d: Date) => d.toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const href = (over: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { kind: kind ?? '', q, ...over };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    const s = u.toString();
    return `/${slug}/documents${s ? `?${s}` : ''}`;
  };

  return (
    <main id="main" className="mx-auto flex w-full max-w-[1100px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle title="Invoices & receipts" sub="Invoices, credit notes and receipts from car bookings. Issued documents never change; a correction is a credit note." />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Document type" className="flex flex-wrap gap-1.5">
          {KINDS.map((k) => (
            <Link key={k.value} href={href({ kind: k.value || undefined, before: undefined })} aria-current={(kind ?? '') === k.value ? 'page' : undefined}
              className={`rounded-full border px-3 py-1 text-[13px] font-medium ${(kind ?? '') === k.value ? 'border-accent bg-accent-soft text-accent-text' : 'border-subtle text-fg-2 hover:text-fg'}`}>
              {k.label}
            </Link>
          ))}
        </nav>
        <form action={`/${slug}/documents`} className="flex gap-2" role="search">
          {kind && <input type="hidden" name="kind" value={kind} />}
          <Input name="q" defaultValue={q} placeholder="Number, booking or customer" aria-label="Search documents" className="w-64" />
        </form>
      </div>

      {rows.length === 0 ? (
        <EmptyState title={q || kind ? 'Nothing matches' : 'No documents yet'} sub={q || kind ? 'Try another search or type.' : 'An invoice is issued when a booking is confirmed; receipts follow every payment.'} />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-sm" data-testid="documents-table">
            <thead>
              <tr className="border-b border-subtle text-[12px] uppercase tracking-wide text-fg-3">
                <th className="px-4 py-2.5 text-start font-semibold">Document</th>
                <th className="px-4 py-2.5 text-start font-semibold">Booking</th>
                <th className="px-4 py-2.5 text-start font-semibold">Customer</th>
                <th className="px-4 py-2.5 text-start font-semibold">Issued</th>
                <th className="px-4 py-2.5 text-end font-semibold">{taxWords(ctx.tenant.country).tax}</th>
                <th className="px-4 py-2.5 text-end font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-b border-subtle last:border-0 hover:bg-sunken/50">
                  <td className="px-4 py-2.5">
                    <Link href={`/print/${slug}/documents/${d.id}`} target="_blank" className="flex items-center gap-2 font-medium text-accent-text hover:underline">
                      <Pill tone={KIND_TONE[d.kind]} dot={false}>{KIND_LABEL[d.kind]}</Pill><span className="mono">{d.number}</span>
                    </Link>
                  </td>
                  <td className="px-4 py-2.5"><Link href={`/${slug}/reservations/${d.bookingId}`} className="mono hover:underline">{d.bookingNumber}</Link></td>
                  <td className="px-4 py-2.5">{d.buyer}</td>
                  <td className="px-4 py-2.5 text-fg-2">{when(d.issuedAt)}</td>
                  <td className="mono px-4 py-2.5 text-end text-fg-2">{d.kind === 'receipt' ? '—' : fm(d.tax, d.currency)}</td>
                  <td className="mono px-4 py-2.5 text-end font-semibold">{d.kind === 'credit_note' ? '−' : ''}{fm(d.gross, d.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {rows.length === 50 && (
        <Link href={href({ before: rows.at(-1)!.issuedAt.toISOString() })} className="self-center text-sm font-semibold text-accent-text hover:underline">Older documents</Link>
      )}
    </main>
  );
}
