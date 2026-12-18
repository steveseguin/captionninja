const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = [...readFileSync(join(__dirname, '../../capture-pro.html'),'utf8').matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map(m => m[1]).join('\n');
const room='recovery-test';
const key = ts => 'transcription_'+room+'_'+ts;
const capture = text => [{startMs:1000,endMs:12000,text}];
const json = (text,ts) => JSON.stringify(ts===undefined?{cues:capture(text)}:{ts,cues:capture(text)});
const empty = ts => JSON.stringify({ts,cues:[]});

function boot(data=new Map(), config={}) {
  let now = config.now ?? 1700000000000;
  const elements=new Map(), nodes=[], intervals=[];
  let serial=0;
  function element(id,tag='div'){
    if(elements.has(id))return elements.get(id);
    const x={id,tagName:tag.toUpperCase(),innerHTML:'',textContent:'',style:{},children:[],
      value:id==='pauseMs'?'600':id==='lineLen'?'42':'',checked:false,
      classList:{add(){},remove(){},toggle(){}},
      addEventListener(type,f){this[type]=f;},
      appendChild(n){this.children.push(n);},
      remove(){this.removed=true;},
      press(){this.click?.();}
    };
    elements.set(id,x);nodes.push(x);return x;
  }
  const storage=Object.fromEntries(data);
  storage.getItem=k=>data.get(k)??null;
  storage.setItem=(k,v)=>{if(config.failSave)throw new Error('fixture storage full');data.set(k,v);storage[k]=v;};
  storage.removeItem=k=>{data.delete(k);delete storage[k];};
  class Clock extends Date{static now(){return now;}}
  class Recognition{start(){} stop(){}}
  const location={href:'https://caption.ninja/capture-pro.html?room='+room,search:'?room='+room};
  const ctx={URL,URLSearchParams,Date:Clock,console,location,history:{replaceState(){}},
    document:{URL:location.href,body:element('body'),
      getElementById:id=>id==='btnRecoverCapture'?nodes.find(x=>x.id===id&&!x.removed)||null:element(id),
      querySelector:element,createElement:tag=>element(Symbol(tag),tag),addEventListener(type,f){this[type]=f;}},
    localStorage:storage, SpeechRecognition:Recognition, addEventListener(){},
    confirm:()=>config.confirm!==false,
    setInterval(fn,ms){intervals.push({fn,ms});},setTimeout(){return ++serial;},clearTimeout(){},
    createWSPublisher:()=>({connect(){},publish(){}})
  };
  ctx.window=ctx;
  vm.runInNewContext(source,ctx,{filename:'capture-pro.html'});
  return {ctx,data,
    button:()=>element('.toolbar').children.find(x=>!x.removed&&x.textContent.startsWith('Recover ')),
    visible:()=>element('final').innerHTML,
    start:()=>element('btnToggle').press(),
    clear:()=>element('btnClear').press(),
    mark:()=>element('btnMark').press(),
    chapterStatus:()=>element('chapterStatus').textContent,
    chapterHidden:()=>element('chapterPanel').hidden,
    tick:ms=>{now+=ms;},
    key(event,active=null){
      ctx.document.activeElement=active;
      let canceled=false;
      ctx.document.keydown({key:'m',code:'KeyM',preventDefault:()=>{canceled=true;},...event});
      return canceled;
    },
    autosave(){const t=intervals.find(x=>x.ms===30000);assert.ok(t);now+=30000;t.fn();}
  };
}
function recover(f,expectedKey,text){
  assert.ok(f.button());
  assert.equal(f.visible(),'');
  f.button().press();
  assert.equal(f.ctx.saveKey,expectedKey);
  assert.equal(f.ctx.cues[0].text,text);
  assert.ok(f.visible().includes(text));
  assert.equal(f.button(),undefined);
}

test('a newer silent autosave does not hide an older transcript',()=>{
  const older=key(1600000000000), data=new Map([[older,json('Earlier captions',1600000005000)]]);
  const silent=boot(data);silent.start();silent.autosave();
  const blankKey=silent.ctx.saveKey;
  assert.equal(JSON.parse(data.get(blankKey)).cues.length,0);
  const f=boot(data);recover(f,older,'Earlier captions');
  assert.ok(data.has(older)&&data.has(blankKey));
});
test('newest usable save time can belong to the oldest session key',()=>{
  const earlier=key(1600000000000),later=key(1600000001000);
  recover(boot(new Map([[earlier,json('Most recent save',1600000005000)],[later,json('Older save',1600000004000)]])),earlier,'Most recent save');
});
test('bad JSON and malformed cues do not block recovery',()=>{
  const earlier=key(1600000000000);
  const f=boot(new Map([[earlier,json('Valid captions',1600000001000)],[key(1600000002000),'{'],
    [key(1600000003000),JSON.stringify({ts:1600000100000,cues:[{text:'Broken',startMs:3,endMs:1}]})]]));
  recover(f,earlier,'Valid captions');
});
test('legacy snapshots use the timestamp in their own room key',()=>{
  const a=key(1600000000000),b=key(1600000001000);
  const f=boot(new Map([[a,json('Old legacy')],[b,json('Newest legacy')],
    ['transcription_recovery-test_other_1600000002000',json('Wrong room',1600000090000)]]));
  recover(f,b,'Newest legacy');
});
test('a blank-only room offers no recovery',()=>{
  assert.equal(boot(new Map([[key(1600000000000),empty(1600000001000)]])).button(),undefined);
});
test('an active capture cannot be replaced by a stale recovery click',()=>{
  const k=key(1600000000000),f=boot(new Map([[k,json('Saved')]])),btn=f.button();
  f.start();assert.equal(f.button(),undefined);
  const active=f.ctx.saveKey;assert.notEqual(active,k);
  btn.press();assert.equal(f.ctx.saveKey,active);assert.equal(f.ctx.cues.length,0);
});
test('Clear removes the recovered transcript and later autosave does not bring it back',()=>{
  const prev=key(1600000000000),k=key(1600000001000);
  const data=new Map([[prev,json('Different earlier session',1600000000000)],[k,json('Cleared session',1600000005000)]]);
  const f=boot(data);recover(f,k,'Cleared session');f.clear();
  assert.equal(f.visible(),'');assert.equal(data.has(k),false);
  f.autosave();
  assert.deepEqual(JSON.parse(data.get(k)).cues,[]);
  const again=boot(data);assert.equal(again.visible(),'');recover(again,prev,'Different earlier session');
  assert.ok(!again.visible().includes('Cleared session'));
});
test('declining Clear leaves the explicitly recovered captions intact',()=>{
  const k=key(1600000000000),f=boot(new Map([[k,json('Keep captions')]]),{confirm:false});
  recover(f,k,'Keep captions');f.clear();
  assert.ok(f.visible().includes('Keep captions'));
  assert.ok(f.data.has(k));
});
test('a snapshot changed by another tab is not restored by an old prompt',()=>{
  const k=key(1600000000000),f=boot(new Map([[k,json('Initial text')]])),btn=f.button();
  f.data.set(k,json('Changed text',1600000002000));btn.press();
  assert.equal(f.visible(),'');assert.equal(f.ctx.cues.length,0);assert.equal(f.button(),undefined);
});

test('chapter-only session saves immediately and can recover, continue and clear',()=>{
  const data=new Map(), a=boot(data);
  a.mark();
  assert.match(a.chapterStatus(),/Start capture/);
  a.start(); a.tick(2500); a.mark();
  const k=a.ctx.saveKey;
  assert.deepEqual(JSON.parse(data.get(k)).chapters,[{ms:2500,label:'Chapter 1'}]);
  assert.equal(a.chapterHidden(),false);
  const b=boot(data);
  assert.match(b.button().textContent,/0 cues, 1 chapter/);
  b.button().press(); b.tick(1000); b.mark();
  assert.deepEqual(JSON.parse(data.get(k)).chapters,[{ms:2500,label:'Chapter 1'},{ms:3500,label:'Chapter 2'}]);
  b.clear(); assert.equal(data.has(k),false); assert.equal(b.chapterHidden(),true);
  b.autosave();
  assert.equal(boot(data).button(),undefined);
});

test('the recovery clock uses the furthest existing cue or chapter',()=>{
  const k=key(1500000000000), data=new Map([[k,JSON.stringify({cues:[
    {startMs:1000,endMs:9000,text:'Later cue'},
    {startMs:500,endMs:3000,text:'Earlier cue'}
  ],chapters:[{ms:4500,label:'Chapter 1'}]})]]);
  const b=boot(data);b.button().press();b.mark();
  assert.equal(JSON.parse(data.get(k)).chapters[1].ms,9000);
});

test('bad markers do not block recovery of valid captions',()=>{
  const k=key(1500000000000), data=new Map([[k,JSON.stringify({cues:capture('Intact cue'),
    chapters:[{ms:-5,label:'Invalid'},null,{ms:1700,label:'Chapter 1'}]})]]);
  const b=boot(data);recover(b,k,'Intact cue');
  assert.equal(b.ctx.chapters.length,1);
  assert.equal(b.ctx.chapters[0].ms,1700);
});

test('marking with a failed save keeps a downloadable mark and warns',()=>{
  const data=new Map(), f=boot(data,{failSave:true});
  f.start();f.tick(170);f.mark();
  assert.equal(f.ctx.chapters.length,1);
  assert.equal(f.chapterHidden(),false);
  assert.match(f.chapterStatus(),/Local save failed/);
  assert.equal(data.size,0);
});

test('bare M marks once without intercepting input, repeated or composed text',()=>{
  const f=boot();f.start();f.tick(100);
  for(const tagName of ['INPUT','TEXTAREA','SELECT']) assert.equal(f.key({}, {tagName}),false);
  assert.equal(f.key({}, {tagName:'DIV',isContentEditable:true}),false);
  for(const flag of ['repeat','ctrlKey','metaKey','altKey','isComposing']) assert.equal(f.key({[flag]:true}),false);
  assert.equal(f.ctx.chapters.length,0);
  assert.equal(f.key({key:'M',shiftKey:true},{tagName:'BUTTON'}),true);
  assert.equal(f.ctx.chapters.length,1);
});
