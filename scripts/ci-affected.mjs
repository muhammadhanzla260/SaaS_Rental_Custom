/**
 * Which CI jobs a change needs (docs/three-apps/plan.md S6-01). Turborepo lists the packages a change
 * touches plus everything that depends on them; each app's job runs when any of its packages is listed, so a
 * change to a shared package (platform-db, kernel...) runs every app and a change to one app runs only it.
 *
 * Prints GitHub step outputs (name=true|false), one per line:
 *   TURBO_SCM_BASE=<sha> node scripts/ci-affected.mjs >> "$GITHUB_OUTPUT"
 * Without a usable base (first push of a branch, a forced push) every job runs.
 */
import { execFileSync, execSync } from 'node:child_process';

/** The jobs and the packages that select them. A product's job also covers its worker. */
export const JOBS = {
  events: ['@rental/web', '@rental/worker'],
  site: ['@rental/site'],
  property: ['@rental/property', '@rental/property-app'],
  // Platform migrations are checked against every product folder in one job.
  platform: ['@rental/platform-db'],
};

const base = process.env.TURBO_SCM_BASE ?? '';
const usable = /^[0-9a-f]{7,40}$/.test(base) && !/^0+$/.test(base) && (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${base}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/**
 * Files outside every package (the workflow, root scripts, root config, the lockfile) can change any job, so a
 * change to one runs everything. Docs and Markdown change nothing that runs.
 */
const OUTSIDE_PACKAGES = (file) => !/^(apps|packages)\//.test(file) && !/^docs\//.test(file) && !/\.md$/.test(file);

let affected = null;
const outside = usable
  ? execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean).filter(OUTSIDE_PACKAGES)
  : [];
if (outside.length) console.error(`ci-affected: files outside packages changed (${outside.slice(0, 5).join(', ')}${outside.length > 5 ? ', ...' : ''}), running every job`);
if (usable && !outside.length) {
  // A fixed command line (no user input), run through the shell so pnpm resolves on Windows too.
  const out = execSync('pnpm exec turbo ls --affected --output=json', { encoding: 'utf8', env: process.env });
  affected = new Set(JSON.parse(out.slice(out.indexOf('{'))).packages.items.map((i) => i.name));
}
for (const [job, packages] of Object.entries(JOBS)) {
  const run = affected === null || packages.some((p) => affected.has(p));
  console.log(`${job}=${run}`);
}
if (!usable) console.error('ci-affected: no usable base commit, running every job');
else if (affected) console.error(`ci-affected: ${[...affected].sort().join(' ') || '(nothing)'}`);
