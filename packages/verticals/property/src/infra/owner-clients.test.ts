/** Leads are owners who have not signed; clients are those who did. Nobody is in both lists for the same home. */
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createCustomer } from '@rental/platform';
import { schema, setupWorkspace, testDb } from '../testing';
import { requestOwnerContribution } from './bills';
import { markOwnerLeadSigned } from './owner-agreements';
import { listOwnerClients } from './owner-clients';
import { createOwnerLead, listOwnerLeads } from './owner-leads';
import { createLease, createProperty } from './setup';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const me = { type: 'user' as const, userId: `oc-${randomUUID().slice(0, 8)}`, role: 'owner' };
afterAll(async () => { await app.client.end(); await owner.client.end(); });

it('moves an owner from leads to clients on signing, one entry per person, and knows owners added with a home', async () => {
  await owner.db.insert(schema.users).values({ id: me.userId, name: 'Jo', email: `${me.userId}@example.test` });
  const workspace = async () => (await setupWorkspace(db, { userId: me.userId }, { slug: `oc-${randomUUID().slice(0, 8)}`, name: 'Clients' })).id;
  const T = await workspace();
  const person = async (n: string) => (await createCustomer(db, T, me, customerSchema.parse({ firstName: n, lastName: 'T', email: `${n}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  const lead = (street: string) => createOwnerLead(db, T, me, { name: 'Pia Owner', email: 'pia@example.test', phone: '+12105550150', propertyAddress: street, setup: { use: 'residential' } });
  const one = await lead('1 First St');
  const two = await lead('2 Second St');
  const three = await lead('3 Third St');
  expect(await listOwnerClients(db, T)).toEqual([]);

  await markOwnerLeadSigned(db, T, me, one);
  await markOwnerLeadSigned(db, T, me, two);
  const [pia, ...none] = await listOwnerClients(db, T);
  expect(none).toEqual([]);
  expect(pia!.homes.map((h) => [h.name, h.status]).sort()).toEqual([['1 First St', expect.stringMatching(/setup|vacant/)], ['2 Second St', expect.stringMatching(/setup|vacant/)]]);
  expect(pia!.agreements.map((a) => a.leadId).sort()).toEqual([one, two].sort());
  expect((await listOwnerLeads(db, T)).filter((l) => l.stage !== 'signed').map((l) => l.id)).toEqual([three]);

  // An owner whose home was added by hand never was a lead, and is a client all the same.
  const olive = await person('Olive');
  const p = await createProperty(db, T, me, { code: 'ELM', name: 'Elm', line1: '4 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: olive, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
  await createLease(db, T, me, { unitId: p.unitId, tenantPartyId: await person('Terry'), startsOn: '2026-01-01', rentMinor: 100_000, chargePlacementFee: false });
  await requestOwnerContribution(db, T, me, { propertyId: p.propertyId, amountMinor: 50_000, reason: 'Repair reserve', isReserve: true });
  expect(await listOwnerClients(db, T, olive)).toMatchObject([{ signedAt: null, agreements: [], reserveDue: '50000', otherDue: '0', homes: [{ name: 'Elm', status: 'rented', tenant: 'Terry T' }] }]);
  expect(await listOwnerClients(db, T)).toHaveLength(2);
  expect(await listOwnerClients(db, await workspace(), olive)).toEqual([]); // another business never sees them
});
