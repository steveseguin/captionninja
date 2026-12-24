const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const providerSource = fs.readFileSync(path.join(root, 'translation-providers.js'), 'utf8');
const overlaySource = fs.readFileSync(path.join(root, 'overlay-translation.js'), 'utf8');

function harness(provider = 'google', timeout = 6000) {
  let now = 0, timerId = 0;
  const timers = new Map(), calls = [], displayed = [], statuses = [];
  const sand = {window: {}, URL, URLSearchParams, AbortController,
    performance: {now: () => now}, setInterval() {},
    console: {error() {}},
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, {fn, time: now + ms}); return id; },
    clearTimeout(id) { timers.delete(id); },
    fetch(url, options) {
      return new Promise((resolve, reject) => {
        const signal = options.signal;
        assert.ok(signal instanceof AbortSignal);
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {once: true});
        calls.push({signal, complete(text) {
          const body = provider === 'google' ? {data:{translations:[{translatedText:text}]}} :
            provider === 'anthropic' ? {content:[{text}]} : {choices:[{message:{content:text}}]};
          resolve({ok: true, json: async () => body});
        }});
      });
    }
  };
  vm.createContext(sand);
  vm.runInContext(providerSource, sand);
  vm.runInContext(overlaySource, sand);
  const params = new URLSearchParams({tprovider:provider, tkey:'dummy-not-real', googlekey:'dummy-not-real',
    turl: 'https://example.invalid', fromlang:'fr', ttimeout:String(timeout)});
  const translate = sand.createOverlayTranslator(params, 'en', {
    status(s) { statuses.push(s); }, onCaption(data) { displayed.push(data.final); }
  });
  async function flush() { for (let i=0; i<30; i++) await Promise.resolve(); }
  async function advance(ms) {
    const until = now + ms;
    while (true) {
      const entry = [...timers].sort((a,b)=>a[1].time-b[1].time)[0];
      if (!entry || entry[1].time > until) break;
      const [id, task] = entry;
      now = task.time; timers.delete(id); task.fn(); await flush();
    }
    now = until; await flush();
  }
  function final(text) { return translate({final:text, ln:'fr'}); }
  return {advance, flush, final, translate, displayed, statuses, calls, timers};
}

for (const provider of ['google', 'openai_compat', 'anthropic']) {
  test(provider + ': lone stalled final displays original after a bounded wait', async () => {
    const h = harness(provider);
    h.final('original'); await h.advance(29999);
    assert.deepEqual(h.displayed, []);
    assert.equal(h.calls[0].signal.aborted, false);
    await h.advance(1);
    assert.equal(h.calls[0].signal.aborted, true, 'lone final must not stall indefinitely');
    assert.deepEqual(h.displayed, ['original']);
    assert.equal(h.timers.size, 0);
  });
}
test('all stalled finals fall back in arrival order', async () => {
  const h = harness(); h.final('first'); await h.advance(1); h.final('second');
  await h.advance(29999); assert.deepEqual(h.displayed, ['first']);
  await h.advance(1); assert.deepEqual(h.displayed, ['first','second']);
});
test('shorter existing head-of-line timer still unblocks a ready newer final', async () => {
  const h = harness(); h.final('first'); await h.advance(1000); h.final('second');
  h.calls[1].complete('translated second'); await h.flush();
  await h.advance(5999); assert.deepEqual(h.displayed, []);
  await h.advance(1); assert.deepEqual(h.displayed, ['first','translated second']);
  assert.equal(h.calls[1].signal.aborted, false);
  assert.equal(h.timers.size, 0);
});
test('configured longer wait preserves a healthy 45-second translation', async () => {
  const h = harness('openai_compat', 20000); h.final('first');
  await h.advance(45000); assert.equal(h.calls[0].signal.aborted, false);
  h.calls[0].complete('translated'); await h.flush();
  assert.deepEqual(h.displayed, ['translated']); assert.equal(h.timers.size, 0);
});
test('explicit clear aborts only old final and cancels timers before new caption', async () => {
  const h = harness(); h.final('old'); await h.advance(500);
  h.translate({c:true, final:''}); await h.flush();
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.timers.size, 0);
  h.final('new'); h.calls[1].complete('translated new'); await h.flush();
  await h.advance(60000); assert.deepEqual(h.displayed, ['', 'translated new']);
  assert.equal(h.calls[1].signal.aborted, false);
});
