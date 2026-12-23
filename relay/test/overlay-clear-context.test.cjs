const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const helper = fs.readFileSync(path.join(root, 'overlay-translation.js'), 'utf8');
const editor = fs.readFileSync(path.join(root, 'editor.html'), 'utf8');
const clearExpression = editor.match(/publisher\.publish\((\{ msg: true, final: '', id: publishCounter, c: true \})\)/)[1];
function clearMessage() {
  return vm.runInNewContext('(' + clearExpression + ')', {publishCounter: 2});
}
function renderer(file) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const start = text.indexOf('function processReply(data){');
  const end = text.indexOf(file === 'overlay.html' ? '// connectWebSocket owns reconnects' : 'socket.onclose = function', start);
  assert.ok(start >= 0 && end > start, 'actual overlay message renderer');
  return text.slice(start, end);
}

function harness(file, provider, contextParam) {
  const requests = [], rendered = [], forwarded = [], layers = {output: {innerHTML: ''}, interm: {innerHTML: ''}};
  let worker;
  class Worker {
    constructor() { worker = this; }
    postMessage(message) {
      if (message[0] === 'translate') {
        const [, from, to, lines, id] = message;
        requests.push({text: lines.join('\n'), from, to,
          finish: () => this.onmessage({data: ['translate_reply', ['translated(' + lines.join('\n') + ')'], id]})});
      }
    }
    terminate() {}
  }
  const providers = provider === 'remote' ? {
    resolveConfig: () => ({autoDetect: false, timeoutMs: 30000}),
    canUseRemoteProvider: () => true,
    buildCacheKey: (_config, text, from, target) => [from, target, text].join('|'),
    translateText(_config, text, from, target, {signal}) {
      return new Promise(resolve => requests.push({text, from, to: target, signal,
        finish: () => resolve({translatedText: 'translated(' + text + ')'})}));
    }
  } : undefined;
  const scope = vm.createContext({
    window: {Worker, CaptionTranslationProviders: providers}, Worker,
    AbortController, performance, URLSearchParams,
    console: {log() {}, warn() {}, error() {}}, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    document: {getElementById: id => layers[id]},
    urlParams: new URLSearchParams(), label: '', clearOnNew: false, intermClear: false, interimMaxLines: null,
    idle: null, timeoutSpeed: 0, sanitize: text => text, buildLineMarkup: text => text || '',
    enforceMaxLines() {}, adjustIntermVisibility() {}, tts: {speak() {}}
  });
  vm.runInContext(helper + '\n' + renderer(file), scope);
  const params = new URLSearchParams('fromlang=en&' + contextParam + '=1');
  const translate = scope.createOverlayTranslator(params, 'fr', {
    useContext: true, status() {},
    onCaption(data) { rendered.push({...data}); scope.processReply(data); },
    onTranslation(text, original) { forwarded.push({text, original}); }
  });
  if (worker) {
    worker.onmessage({data: ['import_reply']});
    worker.onmessage({data: ['load_model_reply', 'ready']});
  }
  async function final(text, c = false) {
    const done = translate({msg: true, final: text, ln: 'en', c});
    requests.at(-1).finish();
    await done;
  }
  return {requests, layers, rendered, forwarded, final, translate,
    clear() { translate(clearMessage()); }};
}

for (const file of ['overlay.html', 'overlay_enhanced.html']) {
  for (const provider of ['remote', 'local']) {
    for (const mode of ['context', 'fullcontext']) {
      test(file + ' ' + provider + ' ' + mode + ' starts new context after editor clear', async () => {
        const h = harness(file, provider, mode);
        await h.final('previous caption');
        assert.match(h.layers.output.innerHTML, /previous caption/);
        h.clear();
        assert.doesNotMatch(h.layers.output.innerHTML, /previous caption/);
        await h.final('new caption');
        assert.doesNotMatch(h.layers.output.innerHTML, /previous caption/, 'cleared caption must not reappear');
        assert.equal(h.requests.at(-1).text, 'new caption');
        assert.equal(h.rendered.at(-1).final, 'translated(new caption)');
        assert.equal(h.forwarded.at(-1).text, 'translated(new caption)');
      });
    }
  }
}
for (const provider of ['remote', 'local']) {
  test(provider + ' pending final at clear cannot restore old text or seed next context', async () => {
    const h = harness('overlay.html', provider, 'context');
    await h.final('previous caption');
    const pending = h.translate({msg: true, final: 'pending caption', ln: 'en'});
    const oldRequest = h.requests.at(-1);
    h.clear();
    if (provider === 'remote') assert.equal(oldRequest.signal.aborted, true);
    await h.final('new caption');
    oldRequest.finish();
    await pending;
    assert.equal(h.requests.at(-1).text, 'new caption');
    assert.doesNotMatch(h.layers.output.innerHTML, /previous caption|pending caption/);
    assert.equal(h.forwarded.at(-1).text, 'translated(new caption)');
    assert.equal(h.forwarded.length, 2);
  });
  test(provider + ' nonempty c:true replaces display without resetting normal context', async () => {
    const h = harness('overlay.html', provider, 'context');
    await h.final('previous caption');
    await h.final('new caption', true);
    assert.equal(h.requests.at(-1).text, 'previous caption new caption');
    assert.equal(h.layers.output.innerHTML, 'translated(previous caption new caption)');
  });
}
