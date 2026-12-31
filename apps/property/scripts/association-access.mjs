/**
 * Switch Texas REALTORS forms on or off for a workspace. Only association members may use the forms (each form
 * says so), so Rent Hatch checks the broker's membership first (their NRDS or member ID, with their local board),
 * then runs this. The app can read the switch but never change it.
 *
 *   node apps/property/scripts/association-access.mjs list
 *   node apps/property/scripts/association-access.mjs grant <workspace-slug> --member <id> [--board SABOR] --by "<who checked>" [--note "..."]
 *   node apps/property/scripts/association-access.mjs revoke <workspace-slug> --by "<who>"
 *
 * It uses DATABASE_URL_OWNER (from the environment, or .env.property at the repo root). On the live database,
 * set DATABASE_URL_OWNER to the live owner URL for that one run.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const ownerUrl = () => process.env.DATABASE_URL_OWNER ?? /^DATABASE_URL_OWNER=["']?([^"'\r\n]+)/m.exec(readFileSync(new URL('../../../.env.property', import.meta.url), 'utf8'))?.[1];
const [cmd, slug, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] ?? null : null;
};
const fail = (msg) => { console.error(msg); process.exit(1); };
if (!['list', 'grant', 'revoke'].includes(cmd ?? '')) fail('Use: list | grant <slug> --member <id> --by "<who>" [--board B] [--note N] | revoke <slug> --by "<who>"');
const url = ownerUrl();
if (!url) fail('DATABASE_URL_OWNER is not set.');
const sql = createRequire(new URL('../../../packages/platform-db/package.json', import.meta.url))('postgres')(url, { max: 1, onnotice: () => {} });

try {
  if (cmd === 'list') {
    const r = await sql`select t.slug, t.name, a.member_id, a.board, a.granted_by, a.granted_at::date::text as granted, a.revoked_at::date::text as revoked
      from property.association_access a join public.tenants t on t.id = a.tenant_id order by t.slug`;
    if (!r.length) console.log('No workspace has association forms.');
    for (const x of r) console.log(`${x.slug} (${x.name}): member ${x.member_id}${x.board ? `, ${x.board}` : ''}, by ${x.granted_by} on ${x.granted}${x.revoked ? `, REVOKED ${x.revoked}` : ''}`);
  } else {
    if (!slug) fail('Name the workspace by its slug.');
    const by = opt('by');
    if (!by) fail('Say who checked, with --by.');
    const [t] = await sql`select id, name from public.tenants where slug = ${slug}`;
    if (!t) fail(`No workspace "${slug}".`);
    if (cmd === 'grant') {
      const member = opt('member');
      if (!member) fail('Give the member ID you checked, with --member.');
      await sql`insert into property.association_access (tenant_id, association, member_id, board, note, granted_by)
        values (${t.id}, 'texas_realtors', ${member}, ${opt('board')}, ${opt('note')}, ${by})
        on conflict (tenant_id, association) do update set member_id = excluded.member_id, board = excluded.board, note = excluded.note,
          granted_by = excluded.granted_by, granted_at = now(), revoked_at = null`;
      console.log(`Texas REALTORS forms switched ON for ${t.name} (${slug}).`);
    } else {
      const r = await sql`update property.association_access set revoked_at = now(), note = coalesce(note || ' / ', '') || ${`revoked by ${by}`}
        where tenant_id = ${t.id} and association = 'texas_realtors' and revoked_at is null returning 1`;
      console.log(r.length ? `Texas REALTORS forms switched OFF for ${t.name} (${slug}). Forms already added stay with their packets.` : `${slug} did not have them on.`);
    }
  }
} finally {
  await sql.end();
}
