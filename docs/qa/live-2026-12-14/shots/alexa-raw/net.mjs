import puppeteer from 'puppeteer-core'; import fs from 'node:fs';
const urls=process.argv.slice(2);
const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',userDataDir:'lh/profile-net',args:['--no-sandbox']});
for(const [name,vp,ua] of [['desktop',{width:1440,height:900},null],['phone',{width:390,height:844,isMobile:true,deviceScaleFactor:2,hasTouch:true},'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148']]){
 for(const u of urls){
  const p=await b.newPage(); await p.setViewport(vp); if(ua) await p.setUserAgent(ua);
  const reqs=[]; const errs=[]; 
  p.on('response',async r=>{try{const h=r.headers();const l=+h['content-length']||0;reqs.push({u:r.url(),t:r.request().resourceType(),s:r.status(),l,ce:h['content-encoding']||'',cc:h['cache-control']||''});}catch{}});
  p.on('console',m=>{if(m.type()==='error'||m.type()==='warning')errs.push(m.type()+': '+m.text().slice(0,160))});
  p.on('pageerror',e=>errs.push('pageerror: '+String(e).slice(0,160)));
  const cdp=await p.createCDPSession(); await cdp.send('Network.enable'); let wire=0,byType={}; const typeOf={}; 
  cdp.on('Network.responseReceived',e=>{typeOf[e.requestId]=e.type}); cdp.on('Network.loadingFinished',e=>{wire+=e.encodedDataLength; const t=typeOf[e.requestId]||'x'; byType[t]=(byType[t]||0)+e.encodedDataLength;});
  const t0=Date.now(); let st=0; try{const r=await p.goto(u,{waitUntil:'networkidle0',timeout:45000}); st=r.status();}catch(e){errs.push('nav: '+e.message.slice(0,80))}
  const ms=Date.now()-t0; await new Promise(r=>setTimeout(r,800));
  const hosts={}; reqs.forEach(r=>{try{const h=new URL(r.u).host;hosts[h]=(hosts[h]||0)+1}catch{}});
  const out={name,u,status:st,loadMs:ms,reqs:reqs.length,wireKB:+(wire/1024).toFixed(0),jsKB:+((byType.Script||0)/1024).toFixed(0),cssKB:+((byType.Stylesheet||0)/1024).toFixed(0),fontKB:+((byType.Font||0)/1024).toFixed(0),imgKB:+((byType.Image||0)/1024).toFixed(0),docKB:+((byType.Document||0)/1024).toFixed(0),hosts:Object.entries(hosts).map(([k,v])=>k+':'+v).join(' '),pricingApiCalls:reqs.filter(r=>r.u.includes('site-pricing')).length,third:reqs.filter(r=>/stripe|plaid|google|segment|analytics|gtag|facebook|hotjar|mapbox/i.test(r.u)).map(r=>new URL(r.u).host).filter((v,i,a)=>a.indexOf(v)===i).join(','),errs:errs.slice(0,4)};
  console.log(JSON.stringify(out)); fs.appendFileSync('net.jsonl',JSON.stringify(out)+'\n'); await p.close();
 }}
await b.close();
