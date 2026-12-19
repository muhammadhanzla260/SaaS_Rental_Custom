/**
 * Local QA only: three requests in the Freedom Fun demo approvals inbox (two from the manager, one from
 * an agent), so the inbox can be tried in the browser. Safe to rerun: open demo requests are withdrawn first.
 *
 *   cd packages/db && npx tsx ../../apps/web/scripts/seed-c0-approvals.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { createDb, withTenant } from '@rental/db';
import { requestApproval } from '@rental/platform';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const app = createDb(process.env.DATABASE_URL!, { max: 1 });

const [t] = await owner.client<{ id: string }[]>`select id from tenants where slug = 'freedom-fun-demo'`;
if (!t) throw new Error('Run seed-demo first.');
const [mgr] = await owner.client<{ id: string; name: string }[]>`select id, name from users where email = 'priya@demo.tentpole.test'`;
if (!mgr) throw new Error('Run seed-demo first.');
await owner.client`update approvals set status = 'cancelled' where tenant_id = ${t.id} and status = 'pending' and subject_id like 'demo-%'`;

await withTenant(app.db, t.id, async (tx) => {
  const by = { kind: 'user' as const, id: mgr.id, name: mgr.name };
  await requestApproval(tx, t.id, { type: 'user', userId: mgr.id }, {
    kind: 'rule', subject: { type: 'cars.reservation', id: 'demo-r-1042' }, title: 'Driver aged 23 in a Lamborghini Huracán',
    reason: 'Rule “Under 25 in a luxury car needs manager approval” fired at Confirm.', requestedBy: by, requiredRole: 'manager',
    command: { name: 'demo.Example.v1', payload: { note: 'Demo request: approving it changes nothing else' } },
    evidence: [{ label: 'Driver', value: 'Omar K., 23, UAE licence (verified)' }, { label: 'Car', value: 'Lamborghini Huracán · Luxury' }, { label: 'Deposit', value: 'AED 5,000.00' }],
  });
  await requestApproval(tx, t.id, { type: 'user', userId: mgr.id }, {
    kind: 'override', subject: { type: 'order', id: 'demo-o-2201' }, title: 'Waive the AED 50 fine admin fee',
    reason: 'Customer disputed the fine with evidence; manager suggests a goodwill waiver.', requestedBy: by,
    diff: { adminFee: { from: 'AED 50.00', to: 'AED 0.00' } },
  });
  await requestApproval(tx, t.id, { type: 'ai' }, {
    kind: 'agent_action', subject: { type: 'cars.reservation', id: 'demo-r-1077' }, title: 'Cancel confirmed rental R-1077 (customer asked in chat)',
    reason: 'Cancelling a confirmed rental needs a person under the reservation agent’s charter.', requestedBy: { kind: 'agent', id: 'reservation-agent', name: 'Reservation agent' },
    requiredRole: 'manager', command: { name: 'demo.Example.v1', payload: { note: 'Demo request' } },
    diff: { status: { from: 'confirmed', to: 'cancelled' }, refund: 'per locked cancellation policy: AED 0.00 fee' },
  });
});
console.log('Three demo approval requests are waiting in /freedom-fun-demo/approvals.');
await owner.client.end();
await app.client.end();
