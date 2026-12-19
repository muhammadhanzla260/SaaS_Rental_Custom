/** Lints the events folder. Migrations before 0044 predate the rules. */
import { lintMigrations } from '@rental/platform-db';
import { eventsMigrations } from './migrations';

const { files, problems } = lintMigrations(eventsMigrations.dir, { firstChecked: 44, hotTables: ['orders', 'order_lines', 'messages', 'audit_log'] });
if (problems.length) {
  console.error(problems.map((p) => `✗ ${p}`).join('\n'));
  console.error(`\n${problems.length} migration problem(s).`);
  process.exit(1);
}
console.log(`✓ ${files} events migrations: journal in order; rules checked from 0044 on.`);
