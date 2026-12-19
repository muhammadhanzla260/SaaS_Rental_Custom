/** Lints the property folder. Every property migration is written after the rules, so all are checked. */
import './app';
import { lintMigrations } from '@rental/platform-db';
import { propertyMigrations } from '../src/migrations';

const { files, problems } = lintMigrations(propertyMigrations.dir, { firstChecked: 0, hotTables: ['audit_log', 'messages'] });
if (problems.length) {
  console.error(problems.map((p) => `✗ ${p}`).join('\n'));
  console.error(`\n${problems.length} migration problem(s).`);
  process.exit(1);
}
console.log(`✓ ${files} property migration(s): journal in order; every rule checked.`);
