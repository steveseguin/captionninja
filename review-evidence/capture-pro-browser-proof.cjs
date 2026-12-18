'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_DIR);
const [base,recovery,timing]=["763938fe6f8871a13052302baa89ccaccf0b801f","7f3c9cf370c87b58de92ada7b0ec2026fcb17426","0bd694ec50feeae919c28af71804063a47a944e3"];
const show=(ref,f)=>execFileSync('git',['show',ref+':'+f],{encoding:'utf8',maxBuffer:8*1024*1024});
const stock=show(base,'capture-pro.html'),draft=show(recovery,'capture-pro.html'),clock=show(timing,'capture-pro.html');
const override=clock.match(/lastStopMs = cues\.reduce[^\r\n]+\r?\n\s*startEpoch = Date\.now\(\) - lastStopMs;/);
assert(override);
const clause=/startEpoch = Date\.now\(\);\r?\n\s*lastStopMs = cues\[cues\.length - 1\]\.endMs;/g;
assert.equal([...draft.matchAll(clause)].length,1);
const combined=draft.replace(clause,override[0]);
const pages={before:stock,after:draft,combined};
const publisher='window.createWSPublisher=()=>({connect(){},publish(){}});';
const textRules=show(base,'text-rules.js');
const server=http.createServer((req,res)=>{
 const m=new URL(req.url,'http://fixture.invalid').pathname.match(/^\/(before|after|combined)\/([^/]+)$/);
 if(!m){res.writeHead(404);res.end();return;}
 const [,side,file]=m;
 const b={'capture-pro.html':pages[side],'ws-publisher.js':publisher,'text-rules.js':textRules}[file];
 if(b===undefined){res.writeHead(404);res.end();return;}
 res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript','Cache-Control':'no-store',
 'Content-Security-Policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:"});
 res.end(b);
});
const epoch=1700000000000, room='offline-capture-recovery', pathFor=(o,side)=>o+'/'+side+'/capture-pro.html?room='+room;
const current=p=>p.locator('#final').innerText();
const browserResults=p=>p.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith('transcription_')).map(k=>[k,JSON.parse(localStorage.getItem(k))])));
const button=p=>p.getByRole('button',{name:/^Recover (?:last session|saved transcript)/});
async function go(b,o,side){
 const ctx=await b.newContext({locale:'en-US',acceptDownloads:false});
 await ctx.route('**/*',r=>new URL(r.request().url()).origin===o?r.continue():r.abort());
 await ctx.addInitScript(()=>{
   class StubRecognition{
     constructor(){window._fixtureRecognition=this;}
     start(){}
     stop(){}
   }
   window.webkitSpeechRecognition=window.SpeechRecognition=StubRecognition;
   window.dispatchFinalFixtureText=text=>{
     const r=Object.assign([{transcript:text}],{isFinal:true});
     window._fixtureRecognition.onresult({resultIndex:0,results:[r]});
   };
 });
 const p=await ctx.newPage();
 await p.clock.install({time:new Date(epoch)});
 await p.goto(pathFor(o,side));
 return [ctx,p];
}
async function saveSpoken(p,text){
 await p.locator('#btnToggle').click();
 await p.clock.runFor(600);
 await p.evaluate(s=>window.dispatchFinalFixtureText(s),text);
 await p.clock.runFor(900);
 assert.match(await current(p),new RegExp(text));
}
async function prime(p){
 await saveSpoken(p,'Earlier saved caption');
 const a=await browserResults(p),older=Object.keys(a)[0];
 assert.equal(Object.keys(a).length,1);assert.equal(a[older].cues.length,1);
 await p.reload();
 await p.clock.runFor(1500);
 await p.locator('#btnToggle').click();
 await p.clock.fastForward(31000);
 const entries=await browserResults(p),blank=Object.keys(entries).find(k=>k!==older);
 assert.equal(Object.keys(entries).length,2);
 assert.deepEqual(entries[blank].cues,[]);
 assert.equal(entries[older].cues[0].text,'Earlier saved caption');
 await p.reload();
 assert.equal(await current(p),'');
 return {older,blank,priorEnd:entries[older].cues[0].endMs};
}
async function silentTest(b,o,side){
 const [ctx,p]=await go(b,o,side);
 try{
   const {older,blank,priorEnd}=await prime(p);
   await button(p).click();
   if(side==='before'){
     assert.equal(await current(p),'');assert.equal(await p.evaluate(()=>window.saveKey),blank);
     assert.equal((await browserResults(p))[older].cues[0].text,'Earlier saved caption');
   }else{
     assert.match(await current(p),/Earlier saved caption/);
     assert.equal(await p.evaluate(()=>window.saveKey),older);
     if(side==='combined'){
       await saveSpoken(p,'New caption after recovery');
       const [a,c]=(await browserResults(p))[older].cues;
       assert.equal(a.endMs,priorEnd);
       assert.equal(c.startMs,priorEnd);
       assert(c.endMs>c.startMs);
     }
     p.once('dialog',d=>d.accept());
     await p.locator('#btnClear').click();
     assert.equal(await current(p),'');assert.equal((await browserResults(p))[older],undefined);
     await p.clock.fastForward(31000);
     assert.deepEqual((await browserResults(p))[older].cues,[]);
     await p.reload();
     assert.equal(await button(p).count(),0);assert.equal(await current(p),'');
   }
   console.log('CAPTURE_PASS storage',side);
 }finally{await ctx.close();}
}
async function staleTest(b,o){
 const [ctx,p]=await go(b,o,'after');
 try{
  const {older}=await prime(p);
  const another=await ctx.newPage();
  await another.goto(pathFor(o,'after'));
  await another.evaluate(k=>localStorage.removeItem(k),older);
  await another.close();
  await button(p).click();
  assert.equal(await current(p),'');
  assert.equal(await button(p).count(),0);
  assert.equal((await browserResults(p))[older],undefined);
  console.log('CAPTURE_PASS another tab removed the offered snapshot');
 }finally{await ctx.close();}
}
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const o='http://127.0.0.1:'+server.address().port,b=await chromium.launch();
 try{
   console.log('CAPTURE_BROWSER',b.version());
   for(const side of ['before','after','combined'])await silentTest(b,o,side);
   await staleTest(b,o);
 }finally{await b.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
