/**
 * Local PostgreSQL 17 for development (same major version as Neon), no Docker needed.
 * Data lives in .data/pg at the repo root. Stop with Ctrl+C.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { repoRoot } from '@rental/platform-db/env';

// pnpm reinstalls on Windows drop the platform package's tiny dist/ (three paths to the binaries), and
// embedded-postgres then cannot start. Put it back before loading it.
function healPlatformPackage() {
  if (process.platform !== 'win32') return;
  const store = resolve(repoRoot, 'node_modules/.pnpm');
  for (const dir of existsSync(store) ? readdirSync(store).filter((d) => d.startsWith('@embedded-postgres+windows-x64@')) : []) {
    const pkg = resolve(store, dir, 'node_modules/@embedded-postgres/windows-x64');
    const dist = resolve(pkg, 'dist');
    if (!existsSync(resolve(pkg, 'native/bin/postgres.exe')) || existsSync(resolve(dist, 'index.js'))) continue;
    mkdirSync(dist, { recursive: true });
    writeFileSync(resolve(dist, 'index.js'), [
      "import path from 'path';",
      "import { fileURLToPath } from 'url';",
      'const __dirname = path.dirname(fileURLToPath(import.meta.url));',
      "export const pg_ctl = path.resolve(__dirname, '..', 'native', 'bin', 'pg_ctl.exe');",
      "export const initdb = path.resolve(__dirname, '..', 'native', 'bin', 'initdb.exe');",
      "export const postgres = path.resolve(__dirname, '..', 'native', 'bin', 'postgres.exe');",
      '',
    ].join('\n'));
    console.log(`Restored ${dir} dist/index.js`);
  }
}
healPlatformPackage();
const { default: EmbeddedPostgres } = await import('embedded-postgres');

const databaseDir = resolve(repoRoot, '.data/pg');
const port = Number(process.env.LOCAL_PG_PORT ?? 54329);

const pg = new EmbeddedPostgres({
  databaseDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: true,
  // UTF-8 like Neon (Windows would otherwise pick WIN1252, which cannot store emoji or most non-Latin names).
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
  onLog: () => {},
});

const fresh = !existsSync(resolve(databaseDir, 'PG_VERSION'));
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase('rental');

console.log(`PostgreSQL ready on 127.0.0.1:${port} (database "rental"). Press Ctrl+C to stop.`);
if (fresh) console.log('New database: run `pnpm db:migrate` next.');

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
