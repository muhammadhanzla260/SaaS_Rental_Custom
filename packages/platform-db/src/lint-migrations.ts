/**
 * Migration linter (plan finding W13, section 12 "expand, backfill, switch, contract"), for any folder:
 *  - every statement separated by "--> statement-breakpoint" (the migrator runs them one by one);
 *  - a new NOT NULL column needs a DEFAULT (or the same migration backfills it before SET NOT NULL);
 *  - DROP TABLE / DROP COLUMN / RENAME only with a "-- contract:" note saying the expand step shipped;
 *  - every CREATE TABLE enables tenant RLS in the same file, or is listed as a login table;
 *  - no plain CREATE INDEX on the folder's big hot tables without a note;
 *  - plain ASCII only (a database created in another encoding refuses some characters);
 *  - the journal lists every file, in order.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Tables with no workspace: RLS on with no policy, reached only through definer functions (see POLICY_EXEMPT).
const LOGIN_TABLES = new Set(['two_factors', 'webhook_events', 'auth_throttle', 'activity_events', 'site_pricing', 'site_pricing_history']);

export type LintOptions = {
  /** Migrations numbered below this are not checked (written before the rules, or generated). */
  firstChecked: number;
  /** Tables too busy for a plain CREATE INDEX. */
  hotTables: string[];
};

export function lintMigrations(dir: string, opts: LintOptions): { files: number; problems: string[] } {
  const hot = new RegExp(`\\bON\\s+"?(?:public\\.)?(${opts.hotTables.join('|')})"?\\b`, 'i');
  const problems: string[] = [];
  const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const journal = JSON.parse(readFileSync(resolve(dir, 'meta/_journal.json'), 'utf8')) as { entries: { idx: number; tag: string; when: number }[] };

  // Journal and files agree, and each entry is later than the one before (the migrator relies on it).
  const tags = journal.entries.map((e) => e.tag);
  files.forEach((f, i) => {
    const tag = f.replace(/\.sql$/, '');
    if (tags[i] !== tag) problems.push(`journal: position ${i} is ${tags[i] ?? '(missing)'} but the file is ${tag}`);
  });
  if (tags.length !== files.length) problems.push(`journal lists ${tags.length} migrations, folder has ${files.length}`);
  journal.entries.forEach((e, i) => {
    if (i > 0 && !(e.when > journal.entries[i - 1]!.when)) problems.push(`journal: ${e.tag} is not later than ${journal.entries[i - 1]!.tag} (when must increase)`);
  });

  for (const f of files) {
    const n = Number(f.slice(0, 4));
    if (n < opts.firstChecked) continue;
    const text = readFileSync(resolve(dir, f), 'utf8');
    const nonAscii = [...text].findIndex((c) => c.charCodeAt(0) > 127);
    if (nonAscii !== -1) problems.push(`${f}: non-ASCII character "${text[nonAscii]}" (a database in another encoding refuses it; write -> not arrows)`);
    const stripComments = (s: string) => s.replace(/--(?!>).*$/gm, '');
    const chunks = text.split('--> statement-breakpoint').map((c) => stripComments(c).trim()).filter(Boolean);

    for (const c of chunks) {
      // More than one top-level statement in a chunk (ignoring ; inside $ bodies and quoted strings).
      const outside = c.replace(/\$\$[\s\S]*?\$\$/g, '$$').replace(/'(?:[^']|'')*'/g, "''");
      const statements = outside.split(';').map((s) => s.trim()).filter(Boolean);
      if (statements.length > 1) problems.push(`${f}: two statements without a breakpoint: "${statements[1]!.slice(0, 60)}…"`);
    }

    const body = stripComments(text);
    for (const m of body.matchAll(/ADD COLUMN\s+(?:IF NOT EXISTS\s+)?"?(\w+)"?\s+[^,;]*?\bNOT NULL\b[^,;]*/gi)) {
      if (!/\bDEFAULT\b/i.test(m[0])) problems.push(`${f}: column ${m[1]} is NOT NULL without a DEFAULT (existing rows would fail; add a default or backfill then SET NOT NULL)`);
    }
    if (/\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+(COLUMN|TO))\b/i.test(body.replace(/DROP\s+(TRIGGER|POLICY|CONSTRAINT|INDEX|FUNCTION)\s+IF\s+EXISTS/gi, '')) && !/--\s*contract:/i.test(text)) {
      problems.push(`${f}: drops or renames without a "-- contract:" note (expand/contract: ship the expand step first)`);
    }
    for (const m of body.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?([\w.]+)"?/gi)) {
      const t = m[1]!;
      if (!LOGIN_TABLES.has(t) && !new RegExp(`app_enable_tenant_rls\\('${t}'`).test(body)) problems.push(`${f}: table ${t} does not enable tenant RLS (SELECT app_enable_tenant_rls('${t}'::regclass))`);
    }
    for (const m of body.matchAll(/CREATE\s+(UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY)[^;]*/gi)) {
      if (hot.test(m[0]) && !/--\s*small-table-ok|--\s*lock-ok/i.test(text)) problems.push(`${f}: index on a hot table locks writes; build it separately (CONCURRENTLY) or add "-- lock-ok: <why>"`);
    }
  }
  return { files: files.length, problems };
}
