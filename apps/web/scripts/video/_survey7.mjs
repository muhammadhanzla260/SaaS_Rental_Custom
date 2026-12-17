// Temporary: what the property demo's repairs page shows (record-property chapter 6).
import puppeteer from 'puppeteer-core';
const B = 'http://localhost:3002', S = `${B}/hatchville-homes`;
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const p = await browser.newPage(); await p.setViewport({ width: 1440, height: 900 });
await p.goto(`${B}/sign-in`, { waitUntil: 'networkidle2' });
await p.type('#si-email', 'jordan@hatchville.test'); await p.keyboard.press('Enter');
await p.waitForSelector('#si-pass', { visible: true, timeout: 15000 });
await p.type('#si-pass', 'Tentpole-2026!'); await p.keyboard.press('Enter');
await p.waitForFunction(() => !location.pathname.startsWith('/sign-in'), { timeout: 30000 });
for (const path of process.argv.slice(2)) { await p.goto(S + path, { waitUntil: 'networkidle2' }); console.log('==', path, p.url()); console.log((await p.evaluate(() => document.querySelector('main')?.innerText ?? '')).slice(0, 2000)); }
await browser.close();
