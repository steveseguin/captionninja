const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_DIR);
const fs = require('node:fs');
const http = require('node:http');
const mode = process.argv[2];
const server = http.createServer((req,res)=>{
  res.setHeader('Permissions-Policy','microphone=()');
  if (req.url === '/clip.mp3') {
    res.setHeader('Content-Type','audio/mpeg');
    fs.createReadStream(process.env.WPT_CLIP).pipe(res);
  } else {
    res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><title>Upstream audio control</title><button id="go">Run</button>');
  }
});
(async()=>{
  let ctx;
  try {
    await new Promise((ok,fail)=>server.listen(43801,'127.0.0.1',ok).once('error',fail));
    ctx=await chromium.launchPersistentContext(process.env.PROFILE,{
      channel:'chrome',headless:false,ignoreDefaultArgs:['--disable-component-update'],
    });
    const page=ctx.pages()[0];
    await page.goto('http://127.0.0.1:43801');
    const setup=await page.evaluate(async()=>{
      const api=window.SpeechRecognition||window.webkitSpeechRecognition;
      const available=await api.available({langs:['en-US'],processLocally:true});
      const mic=(await navigator.permissions.query({name:'microphone'})).state;
      document.querySelector('#go').onclick=()=>{
        window.outcome=(async()=>{
          const ac=new AudioContext();
          try {
            await ac.resume();
            const audio=await (await fetch('/clip.mp3')).arrayBuffer();
            const source=ac.createBufferSource();
            source.buffer=await ac.decodeAudioData(audio);
            const dest=ac.createMediaStreamDestination();
            source.connect(dest);
            const r=new api();
            r.lang='en-US';
            r.processLocally=true;
            r.phrases=[
              new SpeechRecognitionPhrase('ASIC',3),
              new SpeechRecognitionPhrase('FPGA',3)
            ];
            const trace=[];
            const results=[];
            return await new Promise((finish, fail)=>{
              const timer=setTimeout(()=>{
                r.abort();
                fail(Error('No terminal event: '+trace.join(',')));
              },20000);
              for(const name of ['start','audiostart','soundstart','speechstart','speechend','soundend','audioend','nomatch']){
                r.addEventListener(name,()=>trace.push(name));
              }
              r.onresult=e=>{results.push(e.results[e.resultIndex][0].transcript);trace.push('result');};
              r.onerror=e=>{clearTimeout(timer);fail(Error('recognition: '+e.error));};
              r.onend=()=>{clearTimeout(timer);finish({trace,results});};
              source.start();
              r.start(dest.stream.getAudioTracks()[0]);
            });
          } finally {await ac.close();}
        })();
      };
      return { available,mic };
    });
    console.log('WPT_CONTROL_SETUP',mode,JSON.stringify(setup));
    assert.deepEqual(setup,{available:'available',mic:'denied'});
    await page.locator('#go').click();
    const r=await page.evaluate(()=>window.outcome);
    console.log('WPT_CONTROL_RESULT',mode,JSON.stringify(r));
    const text=r.results.join(' ').toLowerCase();
    assert.match(text,/asic/);
    assert.match(text,/expectations/);
    console.log('WPT_CONTROL_PASS',mode);
  } finally {
    if(ctx)await ctx.close();
    server.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
