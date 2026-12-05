import Link from 'next/link';
import { forms1099 } from '@rental/property/server';
import { Card, EmptyState, Notice, PageTitle, Pill } from '@/components/kit/core';
import { mark1099FiledAction, saveTaxProfileAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Panel } from '../../panel';
import { Choose, Page, Table, Text, today, usd } from '../../ui';

export const metadata = { title: '1099s' };

export default async function Forms1099Page({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ year?: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.money');
  const thisYear = Number(today(ctx.tenant.timezone).slice(0, 4));
  const asked = Number((await searchParams).year);
  const year = Number.isInteger(asked) && asked >= 2020 && asked <= thisYear ? asked : thisYear - 1 >= 2020 ? thisYear - 1 : thisYear;
  const f = await forms1099(db, ctx.tenant.id, year);
  const due = f.rows.filter((r) => r.meets);
  const blocked = due.filter((r) => r.missing.length);
  const admin = ctx.can('settings.manage');

  return (
    <Page>
      <p className="text-sm"><Link href={`/${slug}/property/reports`} className="text-accent-text hover:underline">← All reports</Link></p>
      <PageTitle title={`1099s for ${year}`} sub={`Forms are needed at ${usd(f.threshold)} or more in the year. Vendors marked "gets a 1099" get a 1099-NEC; owners get a 1099-MISC for rents. Due to recipients and the IRS by January 31.`}
        actions={<form method="get" className="flex items-end gap-2"><Choose label="Tax year" name="year" defaultValue={String(year)}>{Array.from({ length: Math.max(1, thisYear - 2023) }, (_, i) => thisYear - i).map((y) => <option key={y} value={y}>{y}</option>)}</Choose><button type="submit" className="mb-0.5 rounded-lg border border-subtle px-3 py-2 text-sm font-semibold">Show</button></form>} />
      <Notice>Which e-file service to use is still to be decided. Download the file below and upload it to that service, then mark each form as filed here. Check the amounts with your tax adviser first.</Notice>
      {blocked.length > 0 && <Notice kind="warning">{blocked.length} payee{blocked.length === 1 ? ' is' : 's are'} missing W-9 details or an address. Add them before filing.</Notice>}
      <div className="flex flex-wrap gap-2">
        <a href={`/${slug}/property/reports/1099/export?year=${year}`} className="rounded-lg border border-subtle px-3 py-2 text-sm font-semibold hover:bg-surface-2" data-testid="download-1099">Download file (tax numbers hidden)</a>
        {admin && <a href={`/${slug}/property/reports/1099/export?year=${year}&tin=full`} className="rounded-lg border border-subtle px-3 py-2 text-sm font-semibold hover:bg-surface-2">Download file with full tax numbers (recorded)</a>}
      </div>
      <Card className="p-0" data-testid="forms-1099">
        {f.rows.length === 0 ? <EmptyState title="Nothing to report" sub="No vendor payments or owner rents in this year." /> : (
          <Table head={['Form', 'Payee', 'Tax number', 'Amount', 'Status', '']}>
            {f.rows.map((r) => (
              <tr key={r.form + r.partyId} data-testid="form-1099-row">
                <td>{r.form}</td>
                <td>{r.legalName ?? r.name}<span className="block text-xs text-fg-3">{r.address || 'No address'}</span></td>
                <td>{r.tinLast4 ? `${(r.tinType ?? 'TIN').toUpperCase()} •••${r.tinLast4}` : '-'}</td>
                <td className="mono">{usd(r.amount)}</td>
                <td>{!r.meets ? <Pill tone="neutral">Under {usd(f.threshold)}: no form</Pill> : r.filedAt ? <Pill tone="success">Filed {r.filedAt}</Pill> : r.missing.length ? <Pill tone="warning">Missing {r.missing.join(', ')}</Pill> : <Pill tone="info">Ready</Pill>}</td>
                <td><div className="flex justify-end gap-2">
                  {!r.filedAt && (
                    <Panel label={r.tinLast4 && r.legalName ? 'Edit W-9' : 'Add W-9'} title={`W-9 details for ${r.name}`} sub="The full number is stored sealed; screens only show the last 4." action={saveTaxProfileAction.bind(null, slug)} submit="Save W-9" hidden={{ partyId: r.partyId }} variant="secondary" plus={false} testId="w9-form">
                      <Text label="Legal name (as on the W-9)" name="legalName" defaultValue={r.legalName ?? r.name} />
                      <Choose label="Type" name="tinType" defaultValue={r.tinType ?? 'ssn'}><option value="ssn">SSN (person)</option><option value="ein">EIN (business)</option></Choose>
                      <Text label="Tax number (9 digits)" name="tin" inputMode="numeric" autoComplete="off" />
                      <Text label="W-9 received on" name="w9ReceivedOn" type="date" required={false} />
                    </Panel>
                  )}
                  {r.meets && !r.filedAt && !r.missing.length && (
                    <Panel label="Mark filed" title={`${r.form} for ${r.name} filed`} sub="Recorded once; it cannot be changed." action={mark1099FiledAction.bind(null, slug)} submit="Mark filed" hidden={{ partyId: r.partyId, form: r.form, year: String(year) }} plus={false}>
                      <Text label="E-file confirmation number" name="ref" required={false} />
                    </Panel>
                  )}
                </div></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </Page>
  );
}
