setTimeout(()=>{console.log("WATCHDOG exit");process.exit(3)},100000).unref?.();
// node lh.mjs <preset mobile|desktop> <runs> urls...
import lighthouse from 'lighthouse'; import * as cl from 'chrome-launcher'; import fs from 'node:fs'; import path from 'node:path';
const preset=process.argv[2], runs=+process.argv[3], urls=process.argv.slice(4);
const pd=path.resolve('lh/p-'+preset+'-'+Date.now()); fs.mkdirSync(pd,{recursive:true}); const chrome=await cl.launch({chromePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',chromeFlags:['--headless=new','--no-sandbox','--disable-gpu'],userDataDir:pd});
const cfg = preset==='desktop' ? (await import('lighthouse/core/config/desktop-config.js')).default : undefined;
for(const u of urls){ for(let i=0;i<runs;i++){
  try{
  const r=await lighthouse(u,{port:chrome.port,output:'json',logLevel:'error',onlyCategories:['performance','best-practices'],formFactor:preset},cfg);
  const a=r.lhr.audits, g=k=>a[k]?.numericValue;
  const rs=a['resource-summary']?.details?.items||[]; const by=Object.fromEntries(rs.map(x=>[x.resourceType,[x.requestCount,x.transferSize]]));
  const out={t:new Date().toISOString(),url:u,preset,run:i+1,perf:Math.round((r.lhr.categories.performance.score||0)*100),bp:Math.round((r.lhr.categories['best-practices'].score||0)*100),fcp:g('first-contentful-paint'),lcp:g('largest-contentful-paint'),cls:g('cumulative-layout-shift'),tbt:g('total-blocking-time'),si:g('speed-index'),ttfb:g('server-response-time'),tti:g('interactive'),bytes:g('total-byte-weight'),reqs:by.total?.[0],js:by.script?.[1],img:by.image?.[1],font:by.font?.[1],media:by.media?.[1],css:by.stylesheet?.[1],lcpEl:a['largest-contentful-paint-element']?.details?.items?.[0]?.items?.[0]?.node?.snippet?.slice(0,90), warn:r.lhr.runWarnings?.length};
  fs.appendFileSync('lh.jsonl',JSON.stringify(out)+'\n'); console.log(u,preset,out.perf,Math.round(out.lcp),out.cls?.toFixed(3));
  }catch(e){console.log('ERR',u,e.message.slice(0,100));}
}}
await chrome.kill();
