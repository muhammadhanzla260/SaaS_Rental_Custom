// usage: node lat.mjs <n> <urls...>   -> runs c=1 then c=3 for each url, prints JSON lines
import fs from 'node:fs';
const n = +process.argv[2]; const urls = process.argv.slice(3);
const cookie = process.env.COOKIE || '';
let bad = 0;
const q = (a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.ceil(p*s.length)-1)]};
async function one(u){
  const t0=performance.now();
  const r = await fetch(u,{headers:{'accept-encoding':'gzip, br','user-agent':'qa-alexa-perf/1.0',...(cookie?{cookie}:{})},redirect:'manual'});
  const t1=performance.now();
  const b = await r.arrayBuffer(); const t2=performance.now();
  if (r.status===429 || r.status>=500) bad++;
  return {s:r.status,ttfb:t1-t0,tot:t2-t0,bytes:b.byteLength,cc:r.headers.get('cache-control'),ce:r.headers.get('content-encoding'),vc:r.headers.get('x-vercel-cache'),vid:r.headers.get('x-vercel-id')};
}
async function run(u,c){
  const res=[]; let i=0;
  async function w(){ while(i<n && bad<3){ i++; const t=Date.now(); res.push(await one(u)); const el=Date.now()-t; if(el<150) await new Promise(r=>setTimeout(r,150-el)); } }
  const t0=Date.now(); await Promise.all(Array.from({length:c},w)); const wall=(Date.now()-t0)/1000;
  const tt=res.map(x=>x.ttfb), to=res.map(x=>x.tot);
  const st={}; res.forEach(x=>st[x.s]=(st[x.s]||0)+1);
  return {url:u,c,n:res.length,status:st,ttfb50:+q(tt,.5).toFixed(0),ttfb95:+q(tt,.95).toFixed(0),tot50:+q(to,.5).toFixed(0),tot95:+q(to,.95).toFixed(0),tot99:+q(to,.99).toFixed(0),rps:+(res.length/wall).toFixed(1),kb:+(res[0].bytes/1024).toFixed(1),cc:res[0].cc,ce:res[0].ce,vc:[...new Set(res.map(x=>x.vc))].join('/'),region:(res[0].vid||'').split('-')[0]};
}
for(const u of urls){ for(const c of [1,3]){ if(bad>=3){console.log('STOP: 429/5xx cluster');process.exit(2);} const r=await run(u,c); console.log(JSON.stringify(r)); fs.appendFileSync(process.env.OUT||'lat.jsonl',JSON.stringify({t:new Date().toISOString(),...r})+'\n'); } }
