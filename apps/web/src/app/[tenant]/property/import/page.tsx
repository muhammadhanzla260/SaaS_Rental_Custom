import Link from 'next/link';
import { IMPORT_COLUMNS, importHistory } from '@rental/property/server';
import { Card, CardHeader, PageTitle, Pill } from '@/components/kit/core';
import { checkImportAction, runImportAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ImportForm } from './import-form';
import { Page } from '../ui';

export const metadata = { title: 'Import properties' };

const EXAMPLE = `${IMPORT_COLUMNS.join(',')}
ELM,Elm House,1 Elm St,San Antonio,TX,Olive Owner,olive@example.com,8,Terry Tenant,terry@example.com,1800,2025-06-01,2026-05-31
OAK,Oak Cottage,7 Oak Ln,San Antonio,TX,Olive Owner,olive@example.com,8,,,,,`;

export default async function ImportPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.manage');
  const history = await importHistory(db, ctx.tenant.id);
  return (
    <Page>
      <p className="text-sm"><Link href={`/${slug}/property/settings`} className="text-accent-text hover:underline">← Back to Settings</Link></p>
      <PageTitle title="Import properties" sub="One line per property: its owner, your fee, and the tenant if it is rented. Owners with the same email become one owner." />
      <Card className="p-5">
        <CardHeader title="1. Make the spreadsheet" sub="Save it as CSV with this header line. Leave the tenant columns empty for a vacant home. Tenants come in as already living there, so no placement fee is charged." />
        <pre className="mono mt-3 overflow-x-auto rounded-lg bg-sunken p-3 text-xs" data-testid="import-example">{EXAMPLE}</pre>
      </Card>
      <Card className="p-5">
        <CardHeader title="2. Paste it here, check, then import" sub="Checking changes nothing. Lines with problems are skipped; fix them and import again (lines already added are skipped by code)." />
        <ImportForm check={checkImportAction.bind(null, slug)} run={runImportAction.bind(null, slug)} />
      </Card>
      {history.length > 0 && (
        <Card className="p-5" data-testid="import-history">
          <CardHeader title="Past imports" />
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {history.map((h) => (
              <li key={h.id} className="rounded-lg border border-subtle p-3">
                <span className="font-semibold">{h.at}</span> · added {h.created} of {h.rows} {h.skipped.length > 0 && <Pill tone="warning">{h.skipped.length} skipped</Pill>}
                {h.skipped.length > 0 && <ul className="mt-1 text-xs text-fg-3">{h.skipped.map((s) => <li key={s.line}>Line {s.line}: {s.reason}</li>)}</ul>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
