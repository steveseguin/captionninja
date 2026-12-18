'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_DIR);
const [base,fix]=["763938fe6f8871a13052302baa89ccaccf0b801f","0a3db948fed9374645f1b39c153efa259975277c"];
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
 const ctx=await b.newContext({locale:'en-US',acceptDownloads:true});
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
async function nativeRead(p,text) {
 return p.evaluate(async text=>{
   const uri=URL.createObjectURL(new Blob([text],{type:'text/vtt'}));
   try {
     const audio=document.createElement('audio'),track=document.createElement('track');
     track.kind='captions';track.src=uri;
     const loaded=new Promise((res,rej)=>{
       const timer=setTimeout(()=>rej(new Error('local WebVTT parser timed out')),3500);
       track.onload=()=>{clearTimeout(timer);res();};
       track.onerror=()=>{clearTimeout(timer);rej(new Error('local WebVTT parser rejected the file'));};
     });
     document.body.appendChild(audio);
     audio.appendChild(track);track.track.mode='hidden';await loaded;
     return Array.from(track.track.cues).map(c=>[c.startTime,c.endTime,c.text]);
   }finally {URL.revokeObjectURL(uri);}
 },text);
}
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const o='http://127.0.0.1:'+server.address().port,b=await chromium.launch();
 try{
   const shots='evidence';fs.mkdirSync(shots,{recursive:true});
   const [,baseline]=await go(b,o,'before');
   await saveSpoken(baseline,'A test caption');
   assert.equal(await baseline.locator('#exportFormat').count(),0);
   const old=await downloadBytes(baseline,()=>baseline.locator('#btnDownload').click());
   assert.match(old.name,/\.srt$/);
   await baseline.locator('.toolbar').screenshot({path:shots+'/before.png',animations:'disabled'});
   const [,p]=await go(b,o,'after');
   await saveSpoken(p,'A test caption');
   const choice=p.getByLabel('Format',{exact:true}), button=p.locator('#btnDownload');
   assert.equal(await choice.inputValue(),'srt');
   const defaultFile=await downloadBytes(p,async()=>{await button.focus();await p.keyboard.press('Space');});
   assert.match(defaultFile.name,/\.srt$/);
   // Independent page clocks start within a few ticks of one another. Compare text and format, then compare exact stable cues.
   assert(defaultFile.content.endsWith('>> A test caption\n\n')&&old.content.endsWith('>> A test caption\n\n'));
   const same=[{startMs:1234,endMs:2345,text:'A test caption'}];
   for(const pane of [baseline,p]) await pane.evaluate(c=>window.cues=c,same);
   const control=await downloadBytes(baseline,()=>baseline.locator('#btnDownload').click());
   const fixed=await downloadBytes(p,()=>button.click());
   assert.equal(control.content,fixed.content);
   await choice.selectOption('vtt');
   await p.locator('.toolbar').screenshot({path:shots+'/after.png',animations:'disabled'});
   const data=[
      {startMs:1234,endMs:2345,text:'A & B <text> --> end'},
      {startMs:3456,endMs:4567,text:'A'.repeat(70)},
      {startMs:86401234,endMs:86402456,text:'Long recording'}
   ];
   await p.evaluate(c=>window.cues=c,data);
   await button.focus();
   const v=await downloadBytes(p,()=>p.keyboard.press('Control+s'));
   assert.match(v.name,/\.vtt$/);
   assert.match(v.content,/^WEBVTT\n\n/);
   assert.match(v.content,/24:00:01\.234 --> 24:00:02\.456/);
   const cues=await nativeRead(p,v.content);
   assert.deepEqual(cues.map(([start,end])=>[start,end]),[[1.234,2.345],[3.456,4.567],[86401.234,86402.456]]);
   assert.match(cues[0][2],/^&gt;&gt; A &amp; B &lt;text&gt; --&gt; end$/);
   assert.equal(cues[1][2],'&gt;&gt; '+'A'.repeat(70));
   assert(await p.locator('#btnToggle').innerText()==='Pause');
   await p.locator('#speakerTag').evaluate(e=>e.checked=false);
   const plain=await downloadBytes(p,()=>button.click());
   assert.match(plain.content,/01\.234 --> 00:00:02\.345\nA &amp;/);
   await choice.selectOption('txt');
   const txt=await downloadBytes(p,async()=>{
     await button.focus();
     await p.keyboard.press('Control+s');
   });
   assert.match(txt.name,/\.txt$/);
   assert.equal(txt.content,data.map(c=>c.text).join('\n')+'\n');
   console.log('CAPTURE_TXT_PASS',b.version(),'real plain-text bytes; punctuation preserved and timestamps omitted');
   const [,m]=await go(b,o,'before');
   await saveSpoken(m,'Caption near a chapter marker');
   const bodyBefore=await m.locator('body').innerText();
   await m.locator('#btnMark').click();
   await m.keyboard.press('m');
   assert.equal((await m.evaluate(()=>window.chapters)).length,2);
   assert.equal(await m.locator('body').innerText(),bodyBefore);
   await m.clock.fastForward(31000);
   const snaps=Object.values(await browserResults(m));
   assert.equal(snaps.length,1);
   assert.equal(snaps[0].cues.length,1);
   assert(!Object.hasOwn(snaps[0],'chapters'));
   const caps=await downloadBytes(m,()=>m.locator('#btnDownload').click());
   assert(!caps.content.includes('Chapter 1')&&!caps.content.includes('Chapter 2'));
   await m.reload();
   await m.getByRole('button',{name:'Recover last session',exact:true}).click();
   assert.match(await current(m),/Caption near a chapter marker/);
   assert.equal(await m.evaluate(()=>window.chapters.length),0);
   console.log('CAPTURE_CHAPTER_GAP',b.version(),'both entry points, no visible update/export/autosave/recovery');
   console.log('CAPTURE_VTT_PASS',b.version(),'stock SRT, byte-identical default, keyboard VTT, native cue parsing, long word and 24h timing, speaker option');
 }finally{await b.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
