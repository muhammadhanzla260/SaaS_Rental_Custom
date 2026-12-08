/** Lints the platform folder. 0000 is the generated baseline, so the rules start at 0001. */
import { lintMigrations, platformMigrations } from '../src';

const { files, problems } = lintMigrations(platformMigrations.dir, { firstChecked: 1, hotTables: ['messages', 'audit_log'] });
if (problems.length) {
  console.error(problems.map((p) => `✗ ${p}`).join('\n'));
  console.error(`\n${problems.length} migration problem(s).`);
  process.exit(1);
}
console.log(`✓ ${files} platform migration(s): journal in order; rules checked from 0001 on.`);
