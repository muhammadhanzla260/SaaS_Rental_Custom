/**
 * E2E fixture: connects freedom-fun-demo to a stand-in QuickBooks and runs one sync (one invoice refused on purpose),
 * so apps/web/scripts/e2e-quickbooks.mjs has data. Local test databases only.
 *   pnpm --filter @rental/db exec tsx ../payments/scripts/e2e-fixture-qbo.ts
 */
import { resolve } from 'node:path';
try { process.loadEnvFile(resolve(import.meta.dirname, '../../../.env')); } catch {}
const { createDb, saveAccountingConnection, queueAccountingBackfill } = await import('@rental/db');
const { syncQuickBooks } = await import('../src/quickbooks-sync');
const { db, client } = createDb(process.env.DATABASE_URL!, { max: 2 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const [t] = await owner.client`select id from tenants where slug = 'freedom-fun-demo'`;
const [u] = await owner.client`select id from users where email = 'jordan@demo.tentpole.test'`;
const tenantId = t!.id as string;
await saveAccountingConnection(db, tenantId, { type: 'user', userId: u!.id }, { environment: 'sandbox', realmId: '9341455', companyName: 'Freedom Fun (sandbox)', accessToken: 'a', accessExpiresAt: new Date(Date.now() + 36e5), refreshToken: 'r', refreshExpiresAt: null });
let n = 500; let calls = 0;
const f = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input); const m = url.match(/\/v3\/company\/[^/]+\/([a-z]+)(?:\/([^?]+))?\?(.*)$/);
  const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
  if (!m) return j({}, 404);
  const [, res, id] = m; calls++;
  const name = ({ invoice: 'Invoice', payment: 'Payment', refundreceipt: 'RefundReceipt', item: 'Item', customer: 'Customer', paymentmethod: 'PaymentMethod', companyinfo: 'CompanyInfo', account: 'Account', creditmemo: 'CreditMemo', salesreceipt: 'SalesReceipt' } as Record<string, string>)[res!]!;
  if (res === 'query') return j({ QueryResponse: url.includes('Account') ? { Account: [{ Id: '4', Name: 'Undeposited Funds', AccountType: 'Other Current Asset', AccountSubType: 'UndepositedFunds' }] } : {} });
  if ((init?.method ?? 'GET') === 'GET') return j({ [name]: { Id: id ?? '1', SyncToken: '0', Balance: 99999 } });
  const body = JSON.parse(String(init!.body));
  // One invoice refused, to show "Needs attention".
  if (name === 'Invoice' && !body.Id && calls % 7 === 0) return j({ Fault: { Error: [{ Detail: 'A business validation error has occurred: Invalid Reference Id: Customer', code: '2500' }] } }, 400);
  return j({ [name]: { ...body, Id: body.Id ?? String(n++), SyncToken: '1' } });
}) as typeof fetch;
console.log('queued', await queueAccountingBackfill(db, tenantId, '2026-01-01'));
console.log(await syncQuickBooks(db, tenantId, { fetch: f, sleep: async () => {}, budgetMs: 120000, limit: 40 }));
await client.end(); await owner.client.end();
