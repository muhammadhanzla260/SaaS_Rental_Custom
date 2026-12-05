#!/usr/bin/env node
/**
 * Architecture rules from the car rental plan (sections 4 and 10), checked on every pull request.
 * Fast, dependency-free, and specific to this codebase (TypeScript strict mode is the general linter).
 *
 *  1. The kernel is pure: no I/O, no Node built-ins except in tests, and it never imports app packages.
 *  2. Verticals never import each other (packages/verticals/events ↔ packages/verticals/cars).
 *  3. Platform code never branches on the vertical (`vertical ===`): it calls a VerticalAdapter.
 *  4. No ad-hoc money maths (`/ 100`, `* 100`) in new packages: use @rental/kernel money.
 *  5. No `console.log` in packages (use the structured logger); tests and scripts are exempt.
 *
 *   node scripts/lint-boundaries.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const problems = [];

function walk(dir, out = []) {
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e === 'node_modules' || e.startsWith('.')) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts)$/.test(e)) out.push(p);
  }
  return out;
}

const rel = (p) => relative(root, p).split(sep).join('/');
const isTest = (p) => /\.test\.tsx?$/.test(p) || p.includes('/tests/');
const report = (file, line, rule, msg) => problems.push(`${rel(file)}:${line}  [${rule}] ${msg}`);

function eachLine(file, fn) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  let inBlock = false;
  lines.forEach((raw, i) => {
    let line = raw;
    if (inBlock) {
      if (line.includes('*/')) {
        inBlock = false;
        line = line.slice(line.indexOf('*/') + 2);
      } else return;
    }
    if (line.trim().startsWith('/*')) {
      if (!line.includes('*/')) inBlock = true;
      return;
    }
    if (line.trim().startsWith('*') || line.trim().startsWith('//')) return;
    fn(line.replace(/\/\/.*$/, ''), i + 1);
  });
}

// Guard: a wrong root would scan nothing and pass silently.
if (walk(join(root, 'packages')).length < 50) {
  console.error(`lint-boundaries: found almost no source files under ${root}packages; refusing to pass.`);
  process.exit(2);
}

// 1. Kernel purity
for (const f of walk(join(root, 'packages/kernel/src'))) {
  if (isTest(rel(f))) continue;
  eachLine(f, (line, n) => {
    const m = /from\s+['"]([^'"]+)['"]/.exec(line);
    if (!m) return;
    const spec = m[1];
    if (spec.startsWith('node:') || ['fs', 'path', 'crypto', 'http', 'https', 'net', 'child_process'].includes(spec)) report(f, n, 'kernel-pure', `kernel imports ${spec} (no I/O in the kernel)`);
    if (/^(postgres|drizzle-orm|next|react|graphile-worker)/.test(spec)) report(f, n, 'kernel-pure', `kernel imports ${spec}`);
    if (spec.startsWith('@rental/')) report(f, n, 'kernel-pure', `kernel imports ${spec} (the kernel depends on nothing in the repo)`);
  });
}

// 1b. Vertical domain code is pure too (pricing, eligibility, settlement run in the browser).
for (const v of ['events', 'cars', 'property']) {
  for (const f of walk(join(root, `packages/verticals/${v}/src/domain`))) {
    if (isTest(rel(f))) continue;
    eachLine(f, (line, n) => {
      const m = /from\s+['"]([^'"]+)['"]/.exec(line);
      if (m && (/^(node:|postgres|drizzle-orm|next|react|@rental\/db)/.test(m[1]) || m[1].includes('/infra'))) report(f, n, 'domain-pure', `domain code imports ${m[1]} (domain may not do I/O)`);
    });
  }
}

// 2. Verticals never import each other
for (const [a, b] of [['events', 'cars'], ['cars', 'events'], ['property', 'events'], ['property', 'cars'], ['events', 'property'], ['cars', 'property']]) {
  for (const f of walk(join(root, `packages/verticals/${a}`))) {
    eachLine(f, (line, n) => {
      if (new RegExp(`from\\s+['"](@rental/${b}|[./]+.*verticals/${b})`).test(line)) report(f, n, 'vertical-isolation', `${a} imports the ${b} vertical`);
    });
  }
}

// 3. Platform code never branches on the vertical
const platformDirs = ['packages/platform', 'packages/kernel/src', 'packages/db/src/services'];
const allowVerticalBranch = new Set(['packages/db/src/services/orders.ts']); // legacy events order service (strangler migration)
for (const d of platformDirs) {
  for (const f of walk(join(root, d))) {
    if (isTest(rel(f)) || allowVerticalBranch.has(rel(f))) continue;
    eachLine(f, (line, n) => {
      if (/\bvertical\s*[!=]==?\s*['"]/.test(line) || /['"](events|cars)['"]\s*[!=]==?\s*\w*vertical\b/.test(line)) report(f, n, 'no-vertical-branch', 'platform code branches on the vertical; use the VerticalAdapter');
    });
  }
}

// 4. No ad-hoc money maths in new packages
for (const d of ['packages/kernel/src', 'packages/verticals', 'packages/platform']) {
  for (const f of walk(join(root, d))) {
    if (isTest(rel(f)) || rel(f) === 'packages/kernel/src/money.ts') continue;
    eachLine(f, (line, n) => {
      const code = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''").replace(/`(?:[^`\\$]|\\.|\$(?!\{))*`/g, '``');
      if (/[/*]\s*100\b(?!\d)/.test(code) && !/10_?000|basis/i.test(code)) report(f, n, 'money-maths', 'ad-hoc /100 or *100: use @rental/kernel money (currency exponents differ: OMR has 3 decimals)');
    });
  }
}

// 5. No console.log in packages
for (const f of walk(join(root, 'packages'))) {
  const r = rel(f);
  if (isTest(r) || r.includes('/scripts/')) continue;
  eachLine(f, (line, n) => {
    // Ignore text inside string literals (e.g. a "node -e console.log(...)" hint).
    const code = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
    if (/\bconsole\.log\(/.test(code)) report(f, n, 'no-console-log', 'use the structured logger');
  });
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} architecture rule violation(s).`);
  process.exit(1);
}
console.log('✓ architecture rules: kernel pure, verticals isolated, no vertical branching, no ad-hoc money maths, no console.log in packages');
