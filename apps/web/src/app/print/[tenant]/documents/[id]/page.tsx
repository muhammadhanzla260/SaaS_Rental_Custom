import { notFound } from 'next/navigation';
import { themeCss, type Corners } from '@rental/core';
import { getIssuedDocument, OrgError, verifyDocument, withTenant } from '@rental/db';
import { format, money, percentLabel } from '@rental/kernel';
import { PrintShell } from '@/components/money/print-shell';
import { fileUrl } from '@/lib/urls';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Document', robots: { index: false, follow: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** English and Arabic side by side (UAE, Qatar and Oman tax documents). */
const TITLE = {
  tax_invoice: { en: 'Tax invoice', ar: 'فاتورة ضريبية' },
  credit_note: { en: 'Tax credit note', ar: 'إشعار دائن ضريبي' },
  receipt: { en: 'Payment receipt', ar: 'إيصال دفع' },
} as const;
const L = {
  number: { en: 'Number', ar: 'الرقم' },
  date: { en: 'Date of issue', ar: 'تاريخ الإصدار' },
  seller: { en: 'From', ar: 'من' },
  buyer: { en: 'Bill to', ar: 'إلى' },
  trn: { en: 'TRN', ar: 'الرقم الضريبي' },
  item: { en: 'Description', ar: 'الوصف' },
  qty: { en: 'Qty', ar: 'الكمية' },
  net: { en: 'Net', ar: 'المبلغ الصافي' },
  vat: { en: 'VAT', ar: 'ضريبة القيمة المضافة' },
  gross: { en: 'Total', ar: 'الإجمالي' },
  totalNet: { en: 'Total excluding VAT', ar: 'الإجمالي غير شامل الضريبة' },
  totalVat: { en: 'VAT', ar: 'ضريبة القيمة المضافة' },
  total: { en: 'Total including VAT', ar: 'الإجمالي شامل الضريبة' },
  received: { en: 'Amount received', ar: 'المبلغ المستلم' },
  corrects: { en: 'Corrects invoice', ar: 'تصحيح للفاتورة' },
} as const;

/** US wording for event and property businesses (QA F-10): sales tax, not VAT; no Arabic. */
const US: Record<string, string> = {
  'Tax invoice': 'Invoice', 'Tax credit note': 'Credit note', TRN: 'Tax ID', VAT: 'Tax', 'Total excluding VAT': 'Subtotal', 'Total including VAT': 'Total',
};

/** English, plus Arabic for a car rental business (UAE, Qatar and Oman tax documents). */
function Both({ k, gulf, className = '' }: { k: { en: string; ar: string }; gulf: boolean; className?: string }) {
  if (!gulf) return <span className={className}>{US[k.en] ?? k.en}</span>;
  return (
    <span className={className}>
      {k.en} <span className="text-fg-3"> · </span><span lang="ar" dir="rtl" className="text-fg-3">{k.ar}</span>
    </span>
  );
}

/** A tax invoice, credit note or receipt exactly as issued (they never change; corrections are credit notes). */
export default async function IssuedDocumentPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'orders.view');
  if (!UUID.test(id)) notFound();
  const d = await withTenant(db, ctx.tenant.id, (tx) => getIssuedDocument(tx, id), { verticals: 'all' }).catch((e) => (e instanceof OrgError ? null : Promise.reject(e)));
  if (!d) notFound();
  const corrects = d.correctsId ? await withTenant(db, ctx.tenant.id, (tx) => getIssuedDocument(tx, d.correctsId!), { verticals: 'all' }).catch(() => null) : null;
  const fm = (n: number) => format(money(n, d.currency), ctx.tenant.locale);
  const t = TITLE[d.kind];
  const intact = verifyDocument(d);
  const logo = fileUrl(ctx.tenant.id, ctx.tenant.logoFileId);
  const issued = d.issuedAt.toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const isReceipt = d.kind === 'receipt';
  const gulf = ctx.tenant.verticals.includes('cars');
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: themeCss(ctx.tenant.brandColor, ctx.tenant.radius as Corners) }} />
      <PrintShell title={`${gulf ? t.en : US[t.en] ?? t.en} ${d.number}`}>
        <article className="flex flex-col gap-6 text-[14px]" data-testid="issued-document">
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {logo && <img src={logo} alt="" className="size-12 rounded-[12px] border border-subtle object-contain p-0.5" />}
              <div>
                <p className="text-[16px] font-bold">{d.seller.legalName || d.seller.name}</p>
                {d.seller.address && <p className="text-fg-2">{d.seller.address}</p>}
                {d.seller.taxId && <p className="text-fg-2"><Both gulf={gulf} k={L.trn} />: <span className="mono">{d.seller.taxId}</span></p>}
              </div>
            </div>
            <div className="text-end">
              <h1 className="text-[22px] font-bold">{gulf ? t.en : US[t.en] ?? t.en}</h1>
              {gulf && <p lang="ar" dir="rtl" className="text-[18px] font-semibold text-fg-2">{t.ar}</p>}
            </div>
          </header>

          <section className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-fg-3"><Both gulf={gulf} k={L.buyer} /></p>
              <p className="font-semibold">{d.buyer.legalName || d.buyer.name}</p>
              {d.buyer.taxId && <p className="text-fg-2"><Both gulf={gulf} k={L.trn} />: <span className="mono">{d.buyer.taxId}</span></p>}
              {d.buyer.email && <p className="text-fg-2">{d.buyer.email}</p>}
              {d.buyer.phone && <p className="text-fg-2">{d.buyer.phone}</p>}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 sm:justify-self-end">
              <dt className="text-fg-3"><Both gulf={gulf} k={L.number} /></dt><dd className="mono font-semibold">{d.number}</dd>
              <dt className="text-fg-3"><Both gulf={gulf} k={L.date} /></dt><dd>{issued}</dd>
              {corrects && (<><dt className="text-fg-3"><Both gulf={gulf} k={L.corrects} /></dt><dd className="mono">{corrects.number}</dd></>)}
            </dl>
          </section>

          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-strong text-[11px] uppercase tracking-wide text-fg-3">
                <th className="py-2 text-start font-semibold"><Both gulf={gulf} k={L.item} /></th>
                {!isReceipt && <th className="py-2 text-end font-semibold"><Both gulf={gulf} k={L.qty} /></th>}
                {!isReceipt && <th className="py-2 text-end font-semibold"><Both gulf={gulf} k={L.net} /></th>}
                {!isReceipt && <th className="py-2 text-end font-semibold"><Both gulf={gulf} k={L.vat} /></th>}
                <th className="py-2 text-end font-semibold"><Both gulf={gulf} k={L.gross} /></th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l, i) => (
                <tr key={i} className="border-b border-subtle">
                  <td className="py-2">{l.label}</td>
                  {!isReceipt && <td className="mono py-2 text-end">{l.quantity}</td>}
                  {!isReceipt && <td className="mono py-2 text-end">{fm(l.net)}</td>}
                  {!isReceipt && <td className="mono py-2 text-end">{fm(l.tax)}</td>}
                  <td className="mono py-2 text-end">{fm(l.gross)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="ms-auto grid w-full max-w-[360px] grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            {!isReceipt && (
              <>
                <dt className="text-fg-2"><Both gulf={gulf} k={L.totalNet} /></dt><dd className="mono text-end">{fm(d.net)}</dd>
                <dt className="text-fg-2"><Both gulf={gulf} k={L.totalVat} /> {percentLabel(d.taxRateBp)}</dt><dd className="mono text-end">{fm(d.tax)}</dd>
              </>
            )}
            <dt className="border-t border-strong pt-2 font-bold"><Both gulf={gulf} k={isReceipt ? L.received : L.total} /></dt>
            <dd className="mono border-t border-strong pt-2 text-end text-[16px] font-bold" data-testid="doc-total">{d.kind === 'credit_note' ? '−' : ''}{fm(d.gross)}</dd>
          </dl>

          <footer className="border-t border-subtle pt-3 text-[11px] text-fg-3">
            {d.currency} · {d.pricesIncludeTax ? 'Prices include VAT' : 'VAT added to prices'} · Fingerprint <span className="mono">{d.contentHash.slice(0, 16)}</span>
            {intact ? ' · unchanged since issue' : ' · WARNING: this document does not match its fingerprint'}
          </footer>
        </article>
      </PrintShell>
    </>
  );
}
