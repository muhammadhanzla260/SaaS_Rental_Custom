// Temporary: screenshots of the property app's staff screens for scripting the property video.
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';
const OUT = process.argv[2]; mkdirSync(OUT, { recursive: true });
const B = 'http://localhost:3002';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const p = await browser.newPage(); await p.setViewport({ width: 1440, height: 900 });
await p.goto(`${B}/sign-in`, { waitUntil: 'networkidle2' });
await p.type('#si-email', 'jordan@hatchville.test'); await p.keyboard.press('Enter');
await p.waitForSelector('#si-pass', { visible: true }); await p.type('#si-pass', 'Tentpole-2026!'); await p.keyboard.press('Enter');
await p.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 2000));
console.log('after sign-in:', p.url());
const pages = (process.argv[3] || 'dashboard,properties,rent,rent/online,rent/deposits,leasing,leases,maintenance,vendors,bills,payouts,month-end,reports,owner-leads,onboarding,inspections,move-out,compliance,documents,notices,settings').split(',');
const notes = [];
for (const path of pages) {
  await p.goto(`${B}/hatchville-homes/${path}`, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 1200));
  await p.screenshot({ path: `${OUT}/${path.replace(/\//g, '_')}.jpg`, type: 'jpeg', quality: 55, fullPage: true });
  const t = await p.evaluate(() => (document.querySelector('main')?.innerText || document.body.innerText).replace(/\n+/g, ' | ').slice(0, 900));
  notes.push(`## ${path}\n${t}\n`);
}
const nav = await p.evaluate(() => [...document.querySelectorAll('nav a')].map((a) => a.textContent.trim()).filter(Boolean).join(' · '));
writeFileSync(`${OUT}/notes.md`, `NAV: ${nav}\n\n` + notes.join('\n'));
await browser.close();
