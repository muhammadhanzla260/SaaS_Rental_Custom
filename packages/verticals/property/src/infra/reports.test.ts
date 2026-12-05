/** Phase D: reports from real postings, CSV and PDF exports, and 1099s. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, withTenant } from '@rental/db';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { clearReceipt, postCharge, recordManualReceipt } from './rent';
import { setPropertySetting } from './config';
import { P } from '../domain/settings';
import { renderPdf } from './pdf';
import { csvCell, forms1099, forms1099Csv, mark1099Filed, REPORTS, reportCsv, reportPdf, runReport, saveTaxProfile } from './reports';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `reports-${run}`, role: 'owner' };
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
let tenantId = '';
let ownerParty = '';
let propertyId = '';

/** Every "n" entry in the cross-reference table must point at the start of its object. */
function validPdf(b: Buffer) {
  const s = b.toString('latin1');
  const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
  if (!s.slice(xref).startsWith('xref')) return false;
  const offsets = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  return s.startsWith('%PDF-1.4') && s.trimEnd().endsWith('%%EOF') && offsets.every((o, i) => s.slice(o).startsWith(`${i + 1} 0 obj`));
}

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Reports', email: `reports-${run}@example.test` });
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `reports-${run}`, name: 'M and G reports',
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  })).id;
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
  const person = async (first: string) => (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: first, lastName: 'Q', email: `${first}-${run}@example.test`, address: { country: 'US', line1: '9 Oak', city: 'San Antonio', region: 'TX', postalCode: '78201' } }))).id;
  ownerParty = await person('olive');
  const p = await createProperty(db, tenantId, actor, { code: 'R1', name: 'Report House', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 1_000, startsOn: '2026-01-01' });
  propertyId = p.propertyId;
  const leaseId = await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: await person('terry'), startsOn: '2026-01-01', rentMinor: 200_000, chargePlacementFee: false });
  await postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 200_000, dueOn: today });
  await postCharge(db, tenantId, actor, { leaseId, code: 'deposit', amountMinor: 100_000, dueOn: today });
  const id = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 250_000, method: 'check', idempotencyKey: `r-${run}` });
  await clearReceipt(db, tenantId, actor, id);
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('reports', () => {
  it('runs every report, and the trust check balances', async () => {
    for (const r of REPORTS) {
      const out = await runReport(db, tenantId, r.key, { from: `${year}-01-01`, to: today, days: 400 });
      expect(out.columns.length).toBeGreaterThan(1);
      expect(validPdf(reportPdf(out, 'M and G'))).toBe(true);
    }
    const trust = await runReport(db, tenantId, 'trust_three_way');
    expect(trust.rows.at(-1)!.amount).toBe(0);
    expect(trust.rows.find((r) => r.line === 'Total trust money')!.amount).toBe(250_000);
  });

  it('shows the figures that were posted', async () => {
    const roll = await runReport(db, tenantId, 'rent_roll');
    expect(roll.rows).toHaveLength(1);
    // Deposit first by default: $1,000 deposit, $1,500 of the rent paid.
    expect(roll.rows[0]).toMatchObject({ property: 'Report House', rent: 200_000 });
    expect(Number(roll.rows[0]!.balance)).toBe(50_000);
    expect(Number(roll.rows[0]!.deposit)).toBe(100_000);
    const income = await runReport(db, tenantId, 'income_by_property', { from: `${year}-01-01`, to: today });
    expect(Number(income.rows[0]!.rent)).toBe(150_000);
    expect(Number(income.rows[0]!.mgmt)).toBe(-15_000);
    const aged = await runReport(db, tenantId, 'delinquency');
    expect(Number(aged.totals!.total)).toBe(50_000);
    await expect(runReport(db, tenantId, 'receipts', { from: '2026-05-01', to: '2026-01-01' })).rejects.toThrow(/before the end/);
    await expect(runReport(db, tenantId, 'nope')).rejects.toThrow(/not found/);
  });

  it('writes CSV that spreadsheets cannot run as formulas', () => {
    const csv = reportCsv({ key: 'x', title: 'X', sub: '', columns: [{ key: 'a', label: 'Name' }, { key: 'b', label: 'Amount', kind: 'money' }], rows: [{ a: '=HYPERLINK("x")', b: -1234 }, { a: 'Smith, J', b: 5 }] });
    expect(csv).toContain(`"'=HYPERLINK(""x"")",-12.34`);
    expect(csv).toContain('"Smith, J",0.05');
  });

  it('draws a long table over several valid pages', () => {
    const pdf = renderPdf({ title: 'Long', blocks: [{ kind: 'table', columns: [{ label: 'A', width: 1 }, { label: 'B', width: 1, align: 'right' }], rows: Array.from({ length: 200 }, (_, i) => [`Row ${i} (paren) \\ back · dot`, String(i)]) }] });
    expect(validPdf(pdf)).toBe(true);
    expect(pdf.toString('latin1')).toMatch(/\/Count [3-9]/);
  });
});

describe('1099s', () => {
  it('lists owners for rents, needs a W-9 before filing, masks the TIN unless asked, and records filing once', async () => {
    await setPropertySetting(db, tenantId, actor, P.form1099ThresholdMinor.key, 100_000);
    let f = await forms1099(db, tenantId, year);
    const row = f.rows.find((r) => r.partyId === ownerParty)!;
    expect(row).toMatchObject({ form: '1099-MISC', amount: 150_000, meets: true, missing: ['TIN (W-9)'] });
    await expect(mark1099Filed(db, tenantId, actor, { year, form: '1099-MISC', partyId: ownerParty })).rejects.toThrow(/TIN/);
    await expect(saveTaxProfile(db, tenantId, actor, { partyId: ownerParty, legalName: 'Olive Q', tinType: 'ssn', tin: '12-34' })).rejects.toThrow(/9 digits/);
    await saveTaxProfile(db, tenantId, actor, { partyId: ownerParty, legalName: 'Olive Q', tinType: 'ssn', tin: '123-45-6789' });
    const [stored] = await withTenant(db, tenantId, (tx) => tx.execute<{ tin_enc: string }>(sql`select tin_enc from property.tax_profiles where party_id = ${ownerParty}`));
    expect(stored!.tin_enc).not.toContain('6789');
    f = await forms1099(db, tenantId, year);
    expect(f.rows.find((r) => r.partyId === ownerParty)).toMatchObject({ tinLast4: '6789', missing: [] });
    expect(await forms1099Csv(db, tenantId, actor, year, false)).toContain('*****6789');
    expect(await forms1099Csv(db, tenantId, actor, year, true)).toContain('123456789');
    await mark1099Filed(db, tenantId, actor, { year, form: '1099-MISC', partyId: ownerParty, ref: 'EF-1' });
    await expect(mark1099Filed(db, tenantId, actor, { year, form: '1099-MISC', partyId: ownerParty })).rejects.toThrow(/Already/);
    expect((await forms1099(db, tenantId, year)).rows.find((r) => r.partyId === ownerParty)!.filedRef).toBe('EF-1');
  });
});

describe('csv cells', () => {
  it('neutralises formulas before quoting, also after spaces', () => {
    expect(csvCell('=HYPERLINK("http://evil.test","x")')).toBe(`"'=HYPERLINK(""http://evil.test"",""x"")"`);
    expect(csvCell('  +1')).toBe("'  +1");
    expect(csvCell('-12.50', true)).toBe('-12.50');
    expect(csvCell('Smith, Jo')).toBe('"Smith, Jo"');
  });
});
