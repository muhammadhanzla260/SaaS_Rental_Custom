#!/usr/bin/env node
/**
 * Architecture rules from the car rental plan (sections 4 and 10), checked on every pull request.
 * Fast, dependency-free, and specific to this codebase (TypeScript strict mode is the general linter).
 *
 *  1. The kernel is pure: no I/O, no Node built-ins except in tests, and it never imports app packages.
 *  2. Verticals never import each other (events, cars and property: none imports another).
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
const VERTICALS = ['events', 'cars', 'property'];
for (const v of VERTICALS) {
  for (const f of walk(join(root, `packages/verticals/${v}/src/domain`))) {
    if (isTest(rel(f))) continue;
    eachLine(f, (line, n) => {
      const m = /from\s+['"]([^'"]+)['"]/.exec(line);
      if (m && (/^(node:|postgres|drizzle-orm|next|react|@rental\/db)/.test(m[1]) || m[1].includes('/infra'))) report(f, n, 'domain-pure', `domain code imports ${m[1]} (domain may not do I/O)`);
    });
  }
}

// 2. Verticals never import each other
for (const [a, b] of VERTICALS.flatMap((x) => VERTICALS.filter((y) => y !== x).map((y) => [x, y]))) {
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
      if (/\bvertical\s*[!=]==?\s*['"]/.test(line) || /['"](events|cars|property)['"]\s*[!=]==?\s*\w*vertical\b/.test(line)) report(f, n, 'no-vertical-branch', 'platform code branches on the vertical; use the VerticalAdapter');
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
  // The structured logger itself writes the JSON lines.
  if (isTest(r) || r.includes('/scripts/') || r === 'packages/platform/src/errors/app/log.ts') continue;
  eachLine(f, (line, n) => {
    // Ignore text inside string literals (e.g. a "node -e console.log(...)" hint).
    const code = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
    if (/\bconsole\.log\(/.test(code)) report(f, n, 'no-console-log', 'use the structured logger');
  });
}

// 6. Three apps (docs/three-apps/plan.md §3.3): which package may import which.
//    apps/<x>         → shared packages + its own vertical only
//    verticals/<x>    → kernel, platform, platform-db, messaging, payments only (never another vertical)
//    shared packages  → never a vertical or an app
//    no relative import may leave its package (everything goes through the package name)
//    outside a context, only its contract/ may be imported
//  Links that exist today and are being removed are listed in scripts/boundary-exceptions.json, per file,
//  with the task that ends them. A file not on that list may not add such a link.
{
  const pkgs = []; // { dir, name, role, product }
  const roleOf = (dir) => {
    const [top, a, b] = dir.split('/');
    if (top === 'apps') {
      if (a === 'site') return { role: 'site' };
      const product = a === 'web' || a === 'worker' ? 'events' : a.replace(/-worker$/, '');
      return { role: 'app', product };
    }
    if (a === 'verticals') return { role: 'vertical', product: b };
    // packages/core and packages/db still hold events code until S1-09 moves it into packages/verticals/events.
    if (a === 'core' || a === 'db') return { role: 'vertical', product: 'events' };
    return { role: 'shared' };
  };
  for (const parent of ['apps', 'packages', 'packages/verticals']) {
    let entries = [];
    try { entries = readdirSync(join(root, parent)); } catch { continue; }
    for (const e of entries) {
      const dir = `${parent}/${e}`;
      try {
        const pj = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
        pkgs.push({ dir, name: pj.name, ...roleOf(dir) });
      } catch { /* not a package */ }
    }
  }
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  const verticalDeps = new Set(['kernel', 'platform', 'platform-db', 'messaging', 'payments']);
  const exceptionsFile = join(root, 'scripts/boundary-exceptions.json');
  const exceptions = JSON.parse(readFileSync(exceptionsFile, 'utf8')).links;
  const allowed = new Set(exceptions.flatMap((x) => x.files.map((f) => `${f}→${x.to}`)));
  const used = new Set();
  // TypeScript's own scanner finds every import form (multi-line, after comments, export-from, import(),
  // require(), type-only), so formatting cannot hide an import.
  const { default: ts } = await import('typescript');
  const sourceRe = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|astro)$/;
  const walkAll = (dir, out = []) => {
    let entries = [];
    try { entries = readdirSync(dir); } catch { return out; }
    for (const e of entries) {
      if (e === 'node_modules' || e === 'dist' || e.startsWith('.')) continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walkAll(p, out);
      else if (sourceRe.test(e)) out.push(p);
    }
    return out;
  };

  for (const p of pkgs) {
    for (const f of walkAll(join(root, p.dir))) {
      const r = rel(f);
      const text = readFileSync(f, 'utf8');
      const lineAt = (pos) => text.slice(0, pos).split('\n').length;
      {
        for (const imp of ts.preProcessFile(text, true, true).importedFiles) {
          const spec = imp.fileName;
          const n = lineAt(imp.pos);
          if (spec.startsWith('.')) {
            const target = rel(join(f, '..', spec));
            if (!target.startsWith(`${p.dir}/`)) report(f, n, 'package-escape', `relative import ${spec} leaves ${p.dir}; import the package by name`);
            continue;
          }
          const mm = /^(@rental\/[^/]+)(\/.*)?$/.exec(spec);
          if (!mm) continue;
          const target = byName.get(mm[1]);
          if (!target || target === p) continue;
          const tShort = target.dir.split('/').pop();
          let why = null;
          if (target.role === 'app') why = `${p.dir} imports the app ${target.name}`;
          else if (p.role === 'shared' && target.role === 'vertical') why = `shared package ${p.name} imports the ${target.product} vertical (${target.name}); use a slot the app fills`;
          else if (p.role === 'vertical' && target.role === 'vertical' && target.product !== p.product) why = `the ${p.product} vertical imports the ${target.product} vertical`;
          else if (p.role === 'vertical' && target.role === 'shared' && !verticalDeps.has(tShort)) why = `vertical ${p.name} imports ${target.name} (verticals use kernel, platform, platform-db, messaging, payments only)`;
          else if ((p.role === 'app' || p.role === 'site') && target.role === 'vertical' && target.product !== p.product) why = `${p.dir} imports the ${target.product} vertical`;
          // Outside a context only its contract/ is public: @rental/platform/<ctx>/(domain|app|infra)/…
          if (!why && mm[2] && /^\/[^/]+\/(domain|app|infra)(\/|$)/.test(mm[2]) && byName.get(mm[1])?.role !== 'vertical') why = `${spec} reaches inside a context; import its contract/`;
          if (!why) continue;
          const key = `${r}→${mm[1]}`;
          if (allowed.has(key)) { used.add(key); continue; }
          report(f, n, 'app-boundary', `${why} → ${mm[1]}`);
        }
      }
    }
  }
  // An exception that no longer matches anything is stale: delete it so the link cannot come back.
  for (const x of exceptions) for (const file of x.files) {
    if (!used.has(`${file}→${x.to}`)) problems.push(`scripts/boundary-exceptions.json  [stale-exception] ${file} no longer imports ${x.to}; remove it from the list`);
  }
}

// Tailwind only generates classes from files it scans. An app that renders screens from a shared package
// (sign-in from @rental/auth, the kit from @rental/ui) must @source that package in its globals.css, or those
// screens lose their layout in production (the events sign-in page did, Dec 2026).
{
  const STYLED = { '@rental/ui': 'packages/ui/src', '@rental/auth': 'packages/auth/src' };
  for (const app of readdirSync(join(root, 'apps'))) {
    const css = join(root, 'apps', app, 'src/app/globals.css');
    let text, pkg;
    try { text = readFileSync(css, 'utf8'); pkg = JSON.parse(readFileSync(join(root, 'apps', app, 'package.json'), 'utf8')); } catch { continue; }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, dir] of Object.entries(STYLED)) {
      if (deps[name] && !new RegExp(`@source\\s+['"][./]*${dir.replace(/\//g, '\\/')}['"]`).test(text)) {
        problems.push(`apps/${app}/src/app/globals.css  [tailwind-source] uses ${name} but does not @source '${dir}': its screens would lose their styles`);
      }
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} architecture rule violation(s).`);
  process.exit(1);
}
console.log('✓ architecture rules: kernel pure, verticals isolated, no vertical branching, no ad-hoc money maths, no console.log in packages, three-app import boundaries, shared screens styled in every app');
