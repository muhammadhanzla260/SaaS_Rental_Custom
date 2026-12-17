// Temporary: portals and detail screens of the property app (for the property video script).
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';
const OUT = process.argv[2]; mkdirSync(OUT, { recursive: true });
const B = 'http://localhost:3002';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const notes = [];
async function session(email, paths) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage(); await p.setViewport({ width: 1440, height: 900 });
  await p.goto(`${B}/sign-in`, { waitUntil: 'networkidle2' });
  await p.type('#si-email', email); await p.keyboard.press('Enter');
  await p.waitForSelector('#si-pass', { visible: true, timeout: 15000 }).catch(() => {});
  await p.type('#si-pass', 'Tentpole-2026!').catch(() => {}); await p.keyboard.press('Enter');
  await new Promise((r) => setTimeout(r, 4000));
  notes.push(`# ${email} landed on ${p.url()}`);
  for (const path of paths) {
    if (path) await p.goto(`${B}${path}`, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
    const name = (path || 'landing-' + email.split('@')[0]).replace(/[/?=]/g, '_');
    await p.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 55, fullPage: true });
    const t = await p.evaluate(() => (document.querySelector('main')?.innerText || document.body.innerText).replace(/\n+/g, ' | ').slice(0, 1200));
    const links = await p.evaluate(() => [...document.querySelectorAll('main a[href]')].slice(0, 15).map((a) => a.getAttribute('href')).join(' '));
    notes.push(`## ${path || '(landing)'}\n${t}\nLINKS: ${links}\n`);
  }
  await ctx.close();
}
await session('jordan@hatchville.test', ['/hatchville-homes/maintenance', '/hatchville-homes/leasing', '/hatchville-homes/inspections']);
// detail pages found from the lists
const p = notes.join('\n');
const wo = p.match(/\/hatchville-homes\/maintenance\/[\w-]+/)?.[0];
const app = p.match(/\/hatchville-homes\/leasing\/applications\/[\w-]+/)?.[0];
const cmp = p.match(/\/hatchville-homes\/inspections\/compare\/[\w-]+/)?.[0];
await session('jordan@hatchville.test', [wo, app, cmp, '/hatchville-homes/month-end'].filter(Boolean));
await session('terry@example.test', ['']);
await session('olivia@example.test', ['']);
writeFileSync(`${OUT}/notes2.md`, notes.join('\n'));
await browser.close();
