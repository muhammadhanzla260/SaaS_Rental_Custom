// Temporary: the events app's products screen today (for record-training chapter 3).
import puppeteer from 'puppeteer-core';
const OUT = process.argv[2];
const B = 'http://localhost:3000';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const p = await browser.newPage(); await p.setViewport({ width: 1440, height: 900 });
await p.goto(`${B}/sign-in`, { waitUntil: 'networkidle2' });
await p.type('#si-email', 'sam.carter@hatchville.test'); await p.keyboard.press('Enter');
await p.waitForSelector('#si-pass', { visible: true, timeout: 15000 }).catch(() => {});
await p.type('#si-pass', 'Tentpole-2026!').catch(() => {}); await p.keyboard.press('Enter');
await new Promise((r) => setTimeout(r, 4000));
console.log('landed', p.url());
await p.goto(`${B}/hatchville-demo/products`, { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 1500));
await p.screenshot({ path: `${OUT}/products.jpg`, type: 'jpeg', quality: 55 });
console.log(await p.evaluate(() => JSON.stringify({
  url: location.pathname,
  aside: document.querySelectorAll('main aside').length,
  asideBtns: [...document.querySelectorAll('main aside button')].map((b) => b.innerText.trim()).slice(0, 10),
  headerBtns: [...document.querySelectorAll('header button, header a')].map((b) => b.innerText.trim()).filter(Boolean).slice(0, 20),
  mainBtns: [...document.querySelectorAll('main button, main [role=radio], main [role=tab]')].map((b) => (b.getAttribute('aria-label') || b.innerText.trim()).slice(0, 30)).filter(Boolean).slice(0, 40),
  inputs: [...document.querySelectorAll('main input, main select')].map((i) => i.getAttribute('aria-label') || i.placeholder || i.name),
  links: [...document.querySelectorAll('main a[href*="/products/"]')].slice(0, 5).map((a) => [a.getAttribute('href'), !!a.querySelector('img'), a.innerText.slice(0, 40)]),
}, null, 1)));
await browser.close();
