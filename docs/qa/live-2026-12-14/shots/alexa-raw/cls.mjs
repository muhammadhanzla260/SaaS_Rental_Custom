import puppeteer from 'puppeteer-core'; import fs from 'node:fs';
const [vpn,...urls]=process.argv.slice(2);
const vp=vpn==='phone'?{width:390,height:844,isMobile:true,deviceScaleFactor:2,hasTouch:true}:{width:1440,height:900};
const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',userDataDir:'lh/p-cls-'+Date.now(),args:['--no-sandbox']});
for(const u of urls){ for(let i=0;i<3;i++){
 const p=await b.newPage(); await p.setViewport(vp);
 await p.evaluateOnNewDocument(()=>{window.__ls=[];window.__lcp=null;new PerformanceObserver(l=>{for(const e of l.getEntries()){if(!e.hadRecentInput)window.__ls.push({v:e.value,t:Math.round(e.startTime),s:e.sources?.map(s=>(s.node?.nodeName||'')+'.'+(s.node?.className||'').toString().slice(0,50)+' '+JSON.stringify(s.previousRect)+'->'+JSON.stringify(s.currentRect))})}}).observe({type:'layout-shift',buffered:true});new PerformanceObserver(l=>{const e=l.getEntries().pop();window.__lcp={t:Math.round(e.startTime),el:(e.element?.nodeName||'')+'.'+(e.element?.className||'').toString().slice(0,60),url:e.url,size:e.size}}).observe({type:'largest-contentful-paint',buffered:true});});
 await p.goto(u,{waitUntil:'networkidle0',timeout:45000}); await new Promise(r=>setTimeout(r,1500));
 const r=await p.evaluate(()=>({ls:window.__ls,lcp:window.__lcp,cls:window.__ls.reduce((a,x)=>a+x.v,0),fonts:[...document.fonts].map(f=>f.family+':'+f.status).slice(0,6)}));
 console.log(u,vpn,i+1,'CLS',r.cls.toFixed(3),'LCP',JSON.stringify(r.lcp)); if(r.cls>0.05) console.log(JSON.stringify(r.ls.slice(0,3)).slice(0,700)); if(i==0)console.log('fonts',r.fonts.join(' '));
 await p.close();}}
await b.close();
