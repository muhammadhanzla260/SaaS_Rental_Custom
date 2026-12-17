import puppeteer from 'puppeteer-core';
const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',userDataDir:'lh/p-vid-'+Date.now(),args:['--no-sandbox']});
for(const [n,vp] of [['desktop',{width:1440,height:900}],['phone',{width:390,height:844,isMobile:true,hasTouch:true}]]){
const p=await b.newPage(); await p.setViewport(vp); const c=await p.createCDPSession(); await c.send('Network.enable'); await c.send('Network.setCacheDisabled',{cacheDisabled:true});
const rs={}; c.on('Network.responseReceived',e=>{if(/video|\.mp4|\.jpg|\.webm/.test(e.response.url))rs[e.requestId]={u:e.response.url,s:e.response.status,t:e.response.headers['content-length']||e.response.headers['Content-Length'],r:e.response.headers['content-range']||'',ct:e.response.mimeType}}); c.on('Network.loadingFinished',e=>{if(rs[e.requestId])rs[e.requestId].enc=e.encodedDataLength});
await p.goto('https://renthatch.org/demo',{waitUntil:'networkidle0'}); await new Promise(r=>setTimeout(r,1500));
const info=await p.evaluate(()=>[...document.querySelectorAll('video')].map(v=>({src:v.currentSrc||v.src,preload:v.preload,autoplay:v.autoplay,paused:v.paused,ready:v.readyState,loop:v.loop,muted:v.muted})));
console.log(n,JSON.stringify(info),JSON.stringify(Object.values(rs)));await p.close();}
await b.close();
