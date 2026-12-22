'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button, Card, CardHeader, Field, Input, Kpi, Notice, Pill, Select, useToast } from '@rental/ui';
import type { ImportDoc, ImportMapping, ImportPreview, ItemTarget } from '@rental/payments';
import { importFromQuickbooksAction, previewQuickbooksImportAction } from '@/server/actions/accounting';

const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const FEES: { value: string; label: string }[] = [
  { value: 'travel', label: 'Travel fee' }, { value: 'waiver', label: 'Damage waiver' }, { value: 'discount', label: 'Discount' },
  { value: 'misc', label: 'Misc fee' }, { value: 'custom', label: 'Custom line (no product)' },
];
const STATUS: Record<ImportDoc['status'], { label: string; tone: 'success' | 'info' | 'warning' | 'neutral' }> = {
  completed: { label: 'Completed', tone: 'neutral' }, booked: { label: 'Booked', tone: 'success' }, quote_sent: { label: 'Quote sent', tone: 'warning' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};
const KIND: Record<ImportDoc['kind'], string> = { invoice: 'Invoice', sales_receipt: 'Sales receipt', estimate: 'Estimate' };
const valueOf = (t: ItemTarget) => (t.kind === 'product' ? `product:${t.productId}` : t.kind);
const targetOf = (v: string): ItemTarget => (v.startsWith('product:') ? { kind: 'product', productId: v.slice(8) } : { kind: v as Exclude<ItemTarget['kind'], 'product'> });

/** Settings › Accounting: bring orders in from QuickBooks (preview, match items, import). */
export function QuickbooksImportCard({ slug }: { slug: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const load = (m: ImportMapping = mapping) => start(async () => {
    const r = await previewQuickbooksImportAction(slug, { from, mapping: m });
    if (r.ok) setPreview(r.data ?? null);
    else toast(r.error ?? 'QuickBooks could not be read.', 'error');
  });
  const choose = (itemId: string, v: string) => {
    const m = { ...mapping, [itemId]: targetOf(v) };
    setMapping(m);
    load(m);
  };
  const doImport = () => start(async () => {
    const r = await importFromQuickbooksAction(slug, { from, mapping });
    if (!r.ok) return void toast(r.error ?? 'The import did not finish.', 'error');
    setResult([r.message, ...(r.data?.failed ?? []).map((f) => `${f.number}: ${f.message}`)].filter(Boolean).join(' '));
    toast(r.message ?? 'Imported.');
    router.refresh();
    const again = await previewQuickbooksImportAction(slug, { from, mapping });
    if (again.ok) setPreview(again.data ?? null);
  });

  const docs = preview?.docs ?? [];
  const already = docs.filter((d) => d.already).length;
  const held = docs.filter((d) => !d.already && d.problems.length).length;

  return (
    <Card className="flex flex-col gap-4 p-5 sm:p-6">
      <CardHeader title="Bring orders in from QuickBooks"
        sub="Copies invoices, sales receipts and open estimates into Rent Hatch as orders, with their customers and payments. Importing emails no one and changes nothing in QuickBooks. After that they are normal orders: an upcoming booking gets your usual reminders, and changes you make update the same QuickBooks invoice." />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From" htmlFor="qb-import-from">
          <Input id="qb-import-from" type="date" value={from} max={new Date().toISOString().slice(0, 10)} onChange={(e) => { setFrom(e.target.value); setPreview(null); setResult(null); }} />
        </Field>
        <Button variant="secondary" pending={pending && !preview} disabled={!from || pending} onClick={() => load()}>{preview ? 'Check again' : 'Preview'}</Button>
      </div>

      {result && <Notice kind="success">{result}</Notice>}

      {preview && (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Kpi label="Ready to import" value={preview.ready} tone={preview.ready ? 'success' : undefined} />
            <Kpi label="Already in Rent Hatch" value={already} />
            <Kpi label="Need a look" value={held} tone={held ? 'warning' : undefined} />
          </div>
          <p className="text-[13px] text-fg-2">
            Found since {day(preview.from)}: {preview.counts.invoices} invoices, {preview.counts.salesReceipts} sales receipts, {preview.counts.estimates} estimates and {preview.counts.payments} payments.
          </p>

          {preview.items.length > 0 && (
            <section className="flex flex-col gap-2" aria-label="QuickBooks items">
              <h3 className="text-sm font-semibold text-fg">What each QuickBooks item becomes</h3>
              <ul className="flex flex-col divide-y divide-line rounded-[var(--radius-control)] border border-line">
                {preview.items.map((i) => (
                  <li key={i.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0 text-sm text-fg">
                      <span className="font-medium">{i.name}</span>
                      <span className="text-fg-3"> · on {i.uses} line{i.uses === 1 ? '' : 's'}</span>
                    </span>
                    <Select aria-label={`${i.name} becomes`} className="sm:w-72" value={valueOf(i.target)} disabled={pending} onChange={(e) => choose(i.id, e.target.value)}>
                      <optgroup label="Product">
                        {preview.products.map((p) => <option key={p.id} value={`product:${p.id}`}>{p.name}</option>)}
                      </optgroup>
                      <optgroup label="Fee or other">
                        {FEES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                      </optgroup>
                    </Select>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {docs.length > 0 && (
            <section className="flex flex-col gap-2" aria-label="Orders to import">
              <h3 className="text-sm font-semibold text-fg">Orders</h3>
              <ul className="flex flex-col divide-y divide-line rounded-[var(--radius-control)] border border-line">
                {docs.map((d) => (
                  <li key={`${d.kind}:${d.remoteId}`} data-doc={d.number} className={`flex flex-col gap-1 px-3 py-2.5 ${d.already ? 'opacity-60' : ''}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-fg">
                        {KIND[d.kind]} {d.number} · {d.customer}{d.customerNew && !d.already ? <span className="font-normal text-fg-3"> (new customer)</span> : null}
                      </span>
                      <span className="flex items-center gap-2">
                        {d.already ? <Pill tone="neutral" dot={false}>Already in Rent Hatch</Pill> : d.problems.length ? <Pill tone="warning">Not imported</Pill> : <Pill tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Pill>}
                        <span className="text-sm font-semibold text-fg tnum">{money(d.totalCents)}</span>
                      </span>
                    </div>
                    <div className="text-[13px] text-fg-2">
                      Event {day(d.eventDate)}{d.eventDateFrom === 'document date' ? <span className="text-warning-fg"> (invoice date, check it)</span> : null} · {d.location} · paid {money(d.paidCents)}
                    </div>
                    {!d.already && d.problems.map((m) => <p key={m} className="text-[13px] text-danger-fg">{m}</p>)}
                    {!d.already && d.notes.map((m) => <p key={m} className="text-[13px] text-fg-3">{m}</p>)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {preview.byHand.length > 0 && (
            <Notice kind="info">
              Not brought in (record these on their orders by hand):{' '}
              {preview.byHand.map((b) => `${b.kind} ${b.number} (${money(b.totalCents)}, ${day(b.date)})`).join(' · ')}
            </Notice>
          )}

          {docs.length === 0 && <Notice kind="info">Nothing in QuickBooks from that date.</Notice>}

          <div className="flex flex-wrap items-center gap-3">
            <Button pending={pending && !!preview} disabled={pending || !preview.ready} onClick={doImport}>
              {preview.ready ? `Import ${preview.ready} order${preview.ready === 1 ? '' : 's'}` : 'Nothing to import'}
            </Button>
            {held > 0 && <span className="text-[13px] text-fg-2">Orders that need a look stay out until fixed. Change an item above, or fix them in QuickBooks and check again.</span>}
          </div>
        </>
      )}
    </Card>
  );
}
