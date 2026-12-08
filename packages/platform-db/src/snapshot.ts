/**
 * A normalised picture of a database schema, read from the catalogs (no pg_dump needed), and the
 * comparison mark-baseline uses: does a live database contain the platform baseline exactly?
 *
 * Every object becomes one entry: key -> definition. Keys name the object and the table or schema it
 * belongs to, so the comparison can tell "an object the product owns" (a table that is not in the
 * baseline, with everything on it) from "something added to a platform table" (not allowed unless listed).
 *
 * Owners are recorded relative to the role taking the snapshot (the migrating owner): `self`, `rental_app` or
 * `other`, because the owner's name differs between hosts. Partitions are not entries of their own (audit_log
 * gets a new one every month): each partitioned table has one `partitions:` entry with the distinct settings
 * of its partitions (RLS, logging, triggers, grants, owner).
 *
 * Left out on purpose: column order, comments, statistics, objects that belong to an extension, and
 * privileges of roles other than rental_app and PUBLIC (a hosted database adds its own API roles). Line
 * endings are normalised (\r\n -> \n) because the migration files are checked out with different line endings
 * on different machines.
 *
 * The whole snapshot runs in one read-only transaction with a fixed search_path (pg_catalog, public, then the
 * schemas holding extensions), so type and default expressions print the same whatever the role's or the
 * pooler's search_path is.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Sql } from 'postgres';

export type Snapshot = { schemas: string[]; entries: Record<string, string> };

/** A snapshot key a product's legacy history may add to a platform table (see LEGACY.md). */
export type Extra = string;

const norm = (s: string | null | undefined) => (s ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
const APP_ROLE = 'rental_app';

export async function snapshot(db: Sql, schemas: string[] = ['public']): Promise<Snapshot> {
  return db.begin('read only', async (sql) => {
    const extSchemas = (await sql`select distinct n.nspname from pg_extension x join pg_namespace n on n.oid = x.extnamespace where n.nspname not in ('pg_catalog', 'public') order by 1`).map((r) => r.nspname as string);
    await sql`select set_config('search_path', ${['pg_catalog', 'public', ...extSchemas].map((s) => `"${s.replace(/"/g, '""')}"`).join(', ')}, true)`;
    return take(sql as unknown as Sql, schemas);
  });
}

/** Owner of an object, relative to the role taking the snapshot. */
const OWNER = (col: string) => `case when ${col} = (select oid from pg_roles where rolname = current_user) then 'self' when ${col} = (select oid from pg_roles where rolname = '${APP_ROLE}') then '${APP_ROLE}' else 'other' end`;

async function take(sql: Sql, schemas: string[]): Promise<Snapshot> {
  const e: Record<string, string> = {};
  const put = (k: string, v: string) => {
    if (k in e) throw new Error(`snapshot: duplicate key ${k}`);
    e[k] = norm(v);
  };
  // Relations of these schemas that are not partitions and not part of an extension.
  const rel = sql`
    select c.oid, n.nspname || '.' || c.relname as name, c.relkind
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any(${schemas}) and not c.relispartition
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.classid = 'pg_class'::regclass and d.deptype = 'e')`;

  for (const s of await sql`select nspname from pg_namespace where nspname = any(${schemas})`) put(`schema:${s.nspname}`, 'exists');
  for (const g of await sql`
    select n.nspname, case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end as grantee,
           string_agg(x.privilege_type, ',' order by x.privilege_type) as privs
    from pg_namespace n, lateral aclexplode(coalesce(n.nspacl, acldefault('n'::"char", n.nspowner))) x
    where n.nspname = any(${schemas}) and (x.grantee = 0 or x.grantee = (select oid from pg_roles where rolname = ${APP_ROLE}))
    group by 1, 2`) {
    put(`schemagrant:${g.nspname}:${g.grantee}`, g.privs);
  }
  for (const x of await sql`select x.extname, x.extnamespace::regnamespace::text as nsp from pg_extension x where x.extname <> 'plpgsql'`) put(`extension:${x.extname}`, `schema=${x.nsp}`);
  // The runtime role: whether it can log in differs per host (NOLOGIN until setAppPassword); what it may bypass may not.
  for (const r of await sql`
    select r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication,
           (select string_agg(b.rolname, ',' order by b.rolname) from pg_auth_members m join pg_roles b on b.oid = m.roleid where m.member = r.oid) as member_of
    from pg_roles r where r.rolname = ${APP_ROLE}`) {
    put(`role:${r.rolname}`, `super=${r.rolsuper} bypassrls=${r.rolbypassrls} createrole=${r.rolcreaterole} createdb=${r.rolcreatedb} replication=${r.rolreplication} member_of=${r.member_of ?? ''}`);
  }

  // Tables
  for (const t of await sql`
    select r.name, r.relkind, c.relrowsecurity, c.relforcerowsecurity, c.reloptions, c.relpersistence,
           case when r.relkind = 'p' then pg_get_partkeydef(r.oid) end as partkey, ${sql.unsafe(OWNER('c.relowner'))} as owner
    from (${rel}) r join pg_class c on c.oid = r.oid where r.relkind in ('r', 'p')`) {
    put(`table:${t.name}`, `kind=${t.relkind} rls=${t.relrowsecurity} force=${t.relforcerowsecurity} persistence=${t.relpersistence} options=${t.reloptions ?? ''} partition=${t.partkey ?? ''} owner=${t.owner}`);
  }
  // Partitions: the distinct settings of a partitioned table's partitions (one line per distinct kind).
  for (const p of await sql`
    select pr.name, string_agg(distinct s.settings, E'\n' order by s.settings) as kinds
    from (${rel}) pr join pg_inherits i on i.inhparent = pr.oid join pg_class c on c.oid = i.inhrelid,
    lateral (select 'rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity || ' persistence=' || c.relpersistence::text
                    || ' options=' || coalesce(array_to_string(c.reloptions, ','), '') || ' owner=' || ${sql.unsafe(OWNER('c.relowner'))}
                    || ' triggers=' || coalesce((select string_agg(g.tgname || (case when g.tgenabled = 'D' then '(disabled)' else '' end), ',' order by g.tgname) from pg_trigger g where g.tgrelid = c.oid and not g.tgisinternal and g.tgparentid = 0), '')
                    || ' grants=' || coalesce((select string_agg((case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end) || ':' || x.privilege_type, ',' order by 1)
                         from aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) x
                         where x.grantee = 0 or x.grantee = (select oid from pg_roles where rolname = ${APP_ROLE})), '') as settings) s
    where pr.relkind = 'p'
    group by pr.name`) {
    put(`partitions:${p.name}`, p.kinds);
  }
  // Columns
  for (const c of await sql`
    select r.name, a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull, a.attidentity, a.attgenerated,
           pg_get_expr(d.adbin, d.adrelid) as def, case when a.attcollation <> t.typcollation then co.collname end as coll
    from (${rel}) r join pg_attribute a on a.attrelid = r.oid
    join pg_type t on t.oid = a.atttypid
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    left join pg_collation co on co.oid = a.attcollation
    where r.relkind in ('r', 'p', 'v', 'm') and a.attnum > 0 and not a.attisdropped`) {
    put(`column:${c.name}.${c.attname}`, `${c.type} notnull=${c.attnotnull} default=${c.def ?? ''} identity=${c.attidentity} generated=${c.attgenerated} collation=${c.coll ?? ''}`);
  }
  // Constraints (not NOT NULL: that is on the column)
  for (const c of await sql`
    select r.name, k.conname, pg_get_constraintdef(k.oid) as def
    from (${rel}) r join pg_constraint k on k.conrelid = r.oid where k.contype <> 'n'`) {
    put(`constraint:${c.name}.${c.conname}`, c.def);
  }
  // Indexes
  for (const i of await sql`
    select r.name, ic.relname as index, pg_get_indexdef(i.indexrelid) as def
    from (${rel}) r join pg_index i on i.indrelid = r.oid join pg_class ic on ic.oid = i.indexrelid`) {
    put(`index:${i.name}.${i.index}`, i.def);
  }
  // Triggers
  for (const t of await sql`
    select r.name, g.tgname, pg_get_triggerdef(g.oid) as def
    from (${rel}) r join pg_trigger g on g.tgrelid = r.oid where not g.tgisinternal`) {
    put(`trigger:${t.name}.${t.tgname}`, t.def);
  }
  // Row-level security policies
  for (const p of await sql`
    select r.name, p.polname, p.polcmd, p.polpermissive,
           (select string_agg(case when x = 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(p.polroles) x) as roles,
           pg_get_expr(p.polqual, p.polrelid) as qual, pg_get_expr(p.polwithcheck, p.polrelid) as chk
    from (${rel}) r join pg_policy p on p.polrelid = r.oid`) {
    put(`policy:${p.name}.${p.polname}`, `cmd=${p.polcmd} permissive=${p.polpermissive} roles=${p.roles} using=${p.qual ?? ''} check=${p.chk ?? ''}`);
  }
  // Views
  for (const v of await sql`select r.name, pg_get_viewdef(r.oid) as def from (${rel}) r where r.relkind in ('v', 'm')`) put(`view:${v.name}`, v.def);
  // Sequences that are not identity columns
  for (const s of await sql`
    select r.name, q.seqtypid::regtype::text as type, q.seqstart, q.seqincrement, q.seqcycle,
           (select dc.relname || '.' || da.attname from pg_depend dp join pg_class dc on dc.oid = dp.refobjid
              join pg_attribute da on da.attrelid = dp.refobjid and da.attnum = dp.refobjsubid
            where dp.objid = r.oid and dp.classid = 'pg_class'::regclass and dp.deptype = 'a') as owned
    from (${rel}) r join pg_sequence q on q.seqrelid = r.oid
    where r.relkind = 'S' and not exists (select 1 from pg_depend dp where dp.objid = r.oid and dp.deptype = 'i')`) {
    put(`sequence:${s.name}`, `${s.type} start=${s.seqstart} increment=${s.seqincrement} cycle=${s.seqcycle} owned=${s.owned ?? ''}`);
  }
  // Privileges on relations and their columns (rental_app and PUBLIC only)
  for (const g of await sql`
    select r.name, case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end as grantee,
           string_agg(x.privilege_type || case when x.is_grantable then '*' else '' end, ',' order by x.privilege_type) as privs
    from (${rel}) r join pg_class c on c.oid = r.oid,
         lateral aclexplode(coalesce(c.relacl, acldefault((case when r.relkind = 'S' then 's' else 'r' end)::"char", c.relowner))) x
    where x.grantee = 0 or x.grantee = (select oid from pg_roles where rolname = ${APP_ROLE})
    group by 1, 2`) {
    put(`grant:${g.name}:${g.grantee}`, g.privs);
  }
  for (const g of await sql`
    select r.name, a.attname, case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end as grantee,
           string_agg(x.privilege_type, ',' order by x.privilege_type) as privs
    from (${rel}) r join pg_attribute a on a.attrelid = r.oid and a.attacl is not null, lateral aclexplode(a.attacl) x
    where x.grantee = 0 or x.grantee = (select oid from pg_roles where rolname = ${APP_ROLE})
    group by 1, 2, 3`) {
    put(`columngrant:${g.name}.${g.attname}:${g.grantee}`, g.privs);
  }
  // Functions and procedures, with who may execute them
  for (const f of await sql`
    select n.nspname || '.' || p.oid::regprocedure::text as name,
           case when p.prokind in ('f', 'p', 'w') then pg_get_functiondef(p.oid) else p.prokind::text end as def, ${sql.unsafe(OWNER('p.proowner'))} as owner,
           (select string_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end, ',' order by 1)
              from aclexplode(coalesce(p.proacl, acldefault('f'::"char", p.proowner))) x
             where x.privilege_type = 'EXECUTE' and (x.grantee = 0 or x.grantee = (select oid from pg_roles where rolname = ${APP_ROLE}))) as exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = any(${schemas})
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e')`) {
    put(`function:${f.name}`, `${f.def}\n-- execute: ${f.exec ?? ''}\n-- owner: ${f.owner}`);
  }
  // Enum, domain and stand-alone composite types
  for (const t of await sql`
    select n.nspname || '.' || t.typname as name, t.typtype,
           case t.typtype
             when 'e' then (select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum where enumtypid = t.oid)
             when 'd' then format_type(t.typbasetype, t.typtypmod) || ' ' || coalesce((select string_agg(pg_get_constraintdef(k.oid), ' ' order by k.conname) from pg_constraint k where k.contypid = t.oid), '')
             else (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ',' order by a.attnum) from pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0)
           end as def
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = any(${schemas}) and (t.typtype in ('e', 'd') or (t.typtype = 'c' and (select relkind from pg_class where oid = t.typrelid) = 'c'))
      and not exists (select 1 from pg_depend d where d.objid = t.oid and d.classid = 'pg_type'::regclass and d.deptype = 'e')`) {
    put(`type:${t.name}`, `${t.typtype} ${t.def ?? ''}`);
  }
  // Default privileges the owner gives rental_app on new objects
  for (const d of await sql`
    select coalesce(d.defaclnamespace::regnamespace::text, '*') as nsp, d.defaclobjtype,
           string_agg(x.privilege_type, ',' order by x.privilege_type) as privs
    from pg_default_acl d, lateral aclexplode(d.defaclacl) x
    where x.grantee = (select oid from pg_roles where rolname = ${APP_ROLE})
      and (d.defaclnamespace = 0 or d.defaclnamespace::regnamespace::text = any(${schemas}))
    group by 1, 2`) {
    put(`defaultgrant:${d.nsp}:${d.defaclobjtype}`, d.privs);
  }
  return { schemas, entries: Object.fromEntries(Object.entries(e).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

/** The object an entry hangs off: a table/view/sequence ("rel:schema.name"), or the entry itself. */
function ownerOf(key: string): string {
  const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const relOf = (s: string) => s.split('.').slice(0, 2).join('.');
  switch (kind) {
    case 'table':
    case 'view':
    case 'sequence':
      return `rel:${rest}`;
    case 'column':
    case 'constraint':
    case 'index':
    case 'trigger':
    case 'policy':
    case 'columngrant':
    case 'partitions':
      return `rel:${relOf(rest)}`;
    case 'grant':
      return `rel:${rest.slice(0, rest.lastIndexOf(':'))}`;
    default:
      return key;
  }
}

/**
 * Differences between a live database and the baseline that are not allowed:
 *  - a baseline object missing or defined differently in the live database;
 *  - something on a baseline table (column, constraint, index, trigger, policy, grant) that the baseline
 *    does not have, unless it is one of `extras`.
 * Objects the product owns (tables, functions, types... that the baseline does not have) are fine.
 */
export function diffAgainstBaseline(live: Snapshot, baseline: Snapshot, extras: Extra[]): string[] {
  const problems: string[] = [];
  const baseOwners = new Set(Object.keys(baseline.entries).map(ownerOf));
  const allowed = new Set(extras);
  for (const [k, v] of Object.entries(baseline.entries)) {
    if (!(k in live.entries)) problems.push(`missing: ${k}`);
    else if (live.entries[k] !== v) problems.push(`differs: ${k}\n      baseline: ${v.replace(/\n/g, '\n                ')}\n      live:     ${live.entries[k]!.replace(/\n/g, '\n                ')}`);
  }
  for (const k of Object.keys(live.entries)) {
    if (k in baseline.entries || allowed.has(k)) continue;
    if (baseOwners.has(ownerOf(k)) && ownerOf(k) !== k) problems.push(`added to a platform object: ${k}`);
  }
  for (const k of extras) if (!(k in live.entries)) problems.push(`listed legacy extra not found (remove it from the list): ${k}`);
  return problems;
}

export function baselineSnapshotPath(platformDir: string) {
  return resolve(platformDir, 'meta/0000_platform_baseline.snapshot.json');
}

export function loadBaselineSnapshot(platformDir: string): Snapshot {
  return JSON.parse(readFileSync(baselineSnapshotPath(platformDir), 'utf8')) as Snapshot;
}
