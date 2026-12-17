// Temporary: payment methods offered on an order's Payment options (record-training chapter 6).
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';
const st = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const B = 'http://localhost:3000';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const p = await browser.newPage(); await p.setViewport({ width: 1440, height: 900 });
await p.goto(`${B}/sign-in`, { waitUntil: 'networkidle2' });
await p.type('#si-email', 'sam.carter@hatchville.test'); await p.keyboard.press('Enter');
await p.waitForSelector('#si-pass', { visible: true, timeout: 15000 });
await p.type('#si-pass', 'Tentpole-2026!'); await p.keyboard.press('Enter');
await new Promise((r) => setTimeout(r, 4000));
await p.goto(`${B}/hatchville-demo/orders/${st.orderC}`, { waitUntil: 'networkidle2' });
await p.evaluate(() => [...document.querySelectorAll('main aside button, main aside a')].find((b) => /Payment options/.test(b.innerText))?.click());
await p.waitForSelector('#po-method', { visible: true, timeout: 15000 });
console.log(await p.evaluate(() => JSON.stringify({ opts: [...document.querySelectorAll('#po-method option')].map((o) => [o.value, o.textContent, o.disabled]), val: document.querySelector('#po-method').value, notes: [...document.querySelectorAll('dialog[open] [role=note], dialog[open] .notice, dialog[open] p')].map((e) => e.innerText).filter((t) => /stripe|card/i.test(t)).slice(0, 5) })));
await browser.close();
