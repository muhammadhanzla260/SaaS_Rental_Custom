/**
 * The two demo logins the property seeds and browser tests use, in the property database: jordan (owner,
 * prepares) and alex (admin, approves), because payouts need two people. Created when missing; local only.
 */
import { randomUUID } from 'node:crypto';
import type { Sql } from 'postgres';
import { hashPassword } from 'better-auth/crypto';

export const DEMO_PASSWORD = 'Tentpole-2026!';
const PEOPLE = [{ email: 'jordan@demo.tentpole.test', name: 'Jordan Reyes' }, { email: 'alex@demo.tentpole.test', name: 'Alex Kim' }];

export async function demoLogins(owner: Sql): Promise<{ jordan: { id: string; email: string; name: string }; alex: { id: string; email: string; name: string } }> {
  const hash = await hashPassword(DEMO_PASSWORD);
  for (const p of PEOPLE) {
    const [u] = await owner<{ id: string }[]>`select id from users where email = ${p.email}`;
    if (u) continue;
    const id = randomUUID();
    await owner`insert into users (id, name, email, email_verified) values (${id}, ${p.name}, ${p.email}, true)`;
    await owner`insert into accounts (id, account_id, provider_id, user_id, password) values (${randomUUID()}, ${id}, 'credential', ${id}, ${hash})`;
  }
  const rows = await owner<{ id: string; email: string; name: string }[]>`select id, email, name from users where email in ${owner(PEOPLE.map((p) => p.email))}`;
  return { jordan: rows.find((r) => r.email.startsWith('jordan'))!, alex: rows.find((r) => r.email.startsWith('alex'))! };
}

/** Refuses anything but a database on this machine. */
export function localOnly(...urls: string[]) {
  for (const u of urls) if (!['localhost', '127.0.0.1'].includes(new URL(u).hostname)) throw new Error('Local databases only.');
}
