'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_DIR);
const [base,fix]=["7f3c9cf370c87b58de92ada7b0ec2026fcb17426","7155abe0ed45f7415e8d48074efc1aa92f738647"];
const show=(ref,f)=>execFileSync('git',['show',ref+':'+f],{encoding:'utf8',maxBuffer:8*1024*1024});
const pages={before:show(base,'capture-pro.html'),after:show(fix,'capture-pro.html')};
const publisher='window.createWSPublisher=()=>({connect(){},publish(){}});';
const textRules=show(base,'text-rules.js');
const server=http.createServer((req,res)=>{
 const m=new URL(req.url,'http://fixture.invalid').pathname.match(/^\/(before|after)\/([^/]+)$/);
 if(!m){res.writeHead(404);res.end();return;}
 const [,side,file]=m;
 const b={'capture-pro.html':pages[side],'ws-publisher.js':publisher,'text-rules.js':textRules}[file];
 if(b===undefined){res.writeHead(404);res.end();return;}
 res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript','Cache-Control':'no-store',
 'Content-Security-Policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; media-src blob:"});
 res.end(b);
});
const epoch=1700000000000, room='offline-capture-recovery', pathFor=(o,side)=>o+'/'+side+'/capture-pro.html?room='+room;
const current=p=>p.locator('#final').innerText();
const browserResults=p=>p.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith('transcription_')).map(k=>[k,JSON.parse(localStorage.getItem(k))])));
const button=p=>p.getByRole('button',{name:/^Recover (?:last session|saved transcript)/});
async function go(b,o,side){
 const ctx=await b.newContext({locale:'en-US',acceptDownloads:true,viewport:{width:800,height:420}});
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
async function downloadBytes(p, action) {
 const [result]=await Promise.all([p.waitForEvent('download',{timeout:5000}),action()]);
 const content=fs.readFileSync(await result.path(),'utf8');
 return {name:result.suggestedFilename(),content};
}
const mark=p=>p.locator('#btnMark').click();
const recover=p=>p.getByRole('button',{name:/^Recover saved transcript/});
const chapters=p=>p.locator('#chapterList li');
const latest=p=>browserResults(p).then(x=>Object.values(x).sort((a,b)=>b.ts-a.ts)[0]);
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const o='http://127.0.0.1:'+server.address().port,b=await chromium.launch();
 const evidence='evidence';fs.mkdirSync(evidence,{recursive:true});
 try{
   const [old,baseline]=await go(b,o,'before');
   await saveSpoken(baseline,'Opening segment');
   await mark(baseline);
   assert.equal(await baseline.locator('#chapterPanel').count(),0);
   assert.equal((await latest(baseline)).chapters,undefined);
   await baseline.screenshot({path:evidence+'/before.png',animations:'disabled',fullPage:true});
   await old.close();
   const [ctx,p]=await go(b,o,'after');
   await mark(p);
   assert.match(await p.getByRole('status').innerText(),/Start capture/);
   await saveSpoken(p,'Opening segment');
   await mark(p);
   await p.clock.runFor(1400);
   await p.locator('#lang').focus();
   await p.keyboard.press('m');
   assert.equal(await chapters(p).count(),1);
   await p.locator('#btnMark').focus();
   await p.keyboard.press('m');
   assert.equal(await chapters(p).count(),2);
   assert.match(await p.getByRole('status').innerText(),/Chapter 2/);
   const snapshot=await latest(p); assert.equal(snapshot.chapters.length,2);
   assert.equal(snapshot.cues.length,1);
   assert(snapshot.chapters[1].ms>snapshot.chapters[0].ms);
   await p.screenshot({path:evidence+'/after.png',animations:'disabled',fullPage:true});
   const file=await downloadBytes(p,async()=>{
     await p.locator('#btnDownloadChapters').focus();
     await p.keyboard.press('Space');
   });
   assert.match(file.name,/^chapters_.*\.txt$/);
   assert.match(file.content,/^\d{2}:\d{2}:\d{2}\.\d{3}\tChapter 1\n\d{2}:\d{2}:\d{2}\.\d{3}\tChapter 2\n$/);
   assert.equal(await p.locator('#btnToggle').innerText(),'Pause');
   await p.reload();assert.match(await recover(p).innerText(),/1 cue, 2 chapters/);
   await recover(p).click();
   assert.equal(await chapters(p).count(),2);
   assert.match(await current(p),/Opening segment/);
   await saveSpoken(p,'Next segment after recovery');
   const resumed=await latest(p);
   assert.equal(resumed.cues[1].startMs,snapshot.chapters[1].ms);
   assert.deepEqual(resumed.chapters,snapshot.chapters);
   p.once('dialog',d=>d.accept());await p.locator('#btnClear').click();
   assert.equal(await chapters(p).count(),0);assert.equal(await current(p),'');
   await p.clock.fastForward(31000);await p.reload();
   assert.equal(await recover(p).count(),0);
   await ctx.close();
   const [ctx2,c]=await go(b,o,'after');
   await c.locator('#btnToggle').click();await c.clock.runFor(1250);await mark(c);
   assert.equal((await latest(c)).cues.length,0);assert.equal((await latest(c)).chapters.length,1);
   await c.reload();assert.match(await recover(c).innerText(),/0 cues, 1 chapter/);
   await recover(c).click();assert.equal(await chapters(c).count(),1);
   await c.evaluate(()=>{Storage.prototype.setItem=()=>{throw new Error('fixture quota');};});
   await mark(c);assert.equal(await chapters(c).count(),2);
   assert.match(await c.getByRole('status').innerText(),/Local save failed/);
   await ctx2.close();
   console.log('CHAPTER_BROWSER_PASS',b.version(),'visible feedback, immediate persistence, real file, keyboard, recovery and continuation, Clear, marker-only and storage failure');
 }finally{await b.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
