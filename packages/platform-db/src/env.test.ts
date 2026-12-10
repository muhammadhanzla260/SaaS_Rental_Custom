/** Each app's env file (task S6-03): a process configured for one app refuses to run as another. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// A throwaway repo layout inside this package (env.ts finds the repo root three folders up from itself, and dotenv
// still resolves from this package), so the real env files are never read.
const here = import.meta.dirname;
const root = resolve(here, `../.env-test-${process.pid}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'packages/platform-db/src'), { recursive: true });
writeFileSync(join(root, 'packages/platform-db/src/env.ts'), readFileSync(resolve(here, 'env.ts'), 'utf8'));
const run = (rhApp: string | undefined, code: string) => {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  if (rhApp) env.RH_APP = rhApp;
  const script = join(root, 'packages/platform-db/src/probe.ts');
  writeFileSync(script, `import { assertApp } from './env';\nvoid assertApp;\n${code}\nconsole.log('ok', process.env.DATABASE_URL ?? '');\n`);
  try {
    return execFileSync(process.execPath, ['--import', 'tsx', script], { env, encoding: 'utf8', cwd: resolve(here, '..'), stdio: 'pipe' }).trim();
  } catch (e) {
    return `refused: ${String((e as { stderr?: string }).stderr ?? e)}`;
  }
};

describe('per-app env files', () => {
  writeFileSync(join(root, '.env'), 'DATABASE_URL=events-db\n');
  writeFileSync(join(root, '.env.property'), 'RH_APP=property\nDATABASE_URL=property-db\n');

  it('events (RH_APP unset) loads .env; property loads .env.property', () => {
    expect(run(undefined, "assertApp('events');")).toBe('ok events-db');
    expect(run('property', "assertApp('property');")).toBe('ok property-db');
  });

  it('refuses a property script started with the events settings, and the other way round', () => {
    expect(run(undefined, "assertApp('property');")).toMatch(/refused: [^]*configured for the events app/);
    expect(run('events', "assertApp('property');")).toMatch(/refused: [^]*configured for the events app/);
    expect(run('property', "assertApp('events');")).toMatch(/refused: [^]*configured for the property app/);
  });

  it('refuses an env file that names another app', () => {
    writeFileSync(join(root, '.env.property'), 'RH_APP=events\nDATABASE_URL=events-db\n');
    expect(run('property', "assertApp('property');")).toMatch(/refused: [^]*\.env\.property is for the events app/);
  });

  it('refuses an unknown app', () => {
    expect(run('billing', '')).toMatch(/refused: [^]*RH_APP="billing" is not an app/);
  });
});
