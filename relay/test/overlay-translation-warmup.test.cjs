/* MPL-2.0 */
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const source = readFileSync(join(__dirname, '../../overlay-translation.js'), 'utf8');

function harness(options = {}) {
  const workers = [];
  const captions = [];
  const translations = [];
  const timers = new Map();
  class Worker {
    constructor() {
      this.sent = [];
      workers.push(this);
    }
    postMessage(message) { this.sent.push(Array.from(message)); }
    emit(...data) { this.onmessage?.({ data }); }
    terminate() { this.terminated = true; }
  }
  const context = {
    window: { Worker }, Worker, console, performance,
    setTimeout: (fn, ms) => {
      const timer = Symbol();
      timers.set(timer, { fn, ms });
      return timer;
    },
    clearTimeout: timer => timers.delete(timer)
  };
  runInNewContext(source, context);
  const caption = context.createOverlayTranslator(new URLSearchParams('fromlang=en'), 'fr', {
    status() {},
    onCaption: data => captions.push({ ...data }),
    onTranslation: (text, original) => translations.push([text, original]),
    ...options
  });
  return { workers, captions, translations, timers, caption };
}

function finals(h) { return h.captions.map(data => data.final); }
function translated(w, text) {
  const message = w.sent.at(-1);
  assert.equal(message[0], 'translate');
  w.emit('translate_reply', [text], message[4]);
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('captions render during import and model download, with no warmup replay', async () => {
  const h = harness();
  const w = h.workers[0];
  h.caption({ interm: 'opening' });
  await tick();
  assert.deepEqual(h.captions, [{ interm: 'opening' }]);
  h.caption({ final: 'opening line' });
  await tick();
  assert.deepEqual(h.captions, [{ interm: 'opening' }, { final: 'opening line' }]);
  assert.deepEqual(w.sent, [['import']]);
  w.emit('import_reply');
  h.caption({ final: 'still loading' });
  h.caption({ final: 'déjà en français', ln: 'fr' });
  await tick();
  assert.deepEqual(finals(h).slice(1), ['opening line', 'still loading', 'déjà en français']);
  assert.deepEqual(w.sent, [['import'], ['load_model', 'en', 'fr']]);
  assert.equal(h.timers.size, 0);
  w.emit('load_model_reply', 'Model successfully loaded');
  await tick();
  assert.equal(h.captions.length, 4);
  assert.deepEqual(h.translations, []);
  const fresh = h.caption({ final: 'fresh', ln: 'en' });
  translated(w, 'nouveau');
  await fresh;
  assert.equal(h.captions.at(-1).final, 'nouveau');
  assert.deepEqual(h.translations, [['nouveau', 'fresh']]);
});

test('a load reply cannot mark a different source or failed pair ready', async () => {
  const h = harness({ useContext: true });
  const w = h.workers[0];
  w.emit('import_reply');
  h.caption({ final: 'eins', ln: 'de' });
  h.caption({ final: 'hola', ln: 'es' });
  await tick();
  assert.deepEqual(finals(h), ['eins', 'hola']);
  assert.deepEqual(w.sent, [['import'], ['load_model', 'en', 'fr']]);
  w.emit('load_model_reply', 'Model successfully loaded');
  assert.deepEqual(w.sent.at(-1), ['load_model', 'es', 'fr']);
  await h.caption({ final: 'esperando', ln: 'es' });
  w.emit('load_model_reply', 'Model loading failed');
  await h.caption({ final: 'sigue', ln: 'es' });
  assert.deepEqual(w.sent, [['import'], ['load_model', 'en', 'fr'], ['load_model', 'es', 'fr']]);
  h.caption({ final: 'noch nicht', ln: 'de' });
  assert.deepEqual(w.sent.at(-1), ['load_model', 'de', 'fr']);
  w.emit('load_model_reply', 'Model successfully loaded. This model is experimental');
  const fresh = h.caption({ final: 'heute', ln: 'de' });
  assert.match(w.sent.at(-1)[3][0], /noch nicht heute/);
  translated(w, 'aujourd’hui');
  await fresh;
  assert.deepEqual(finals(h), ['eins', 'hola', 'esperando', 'sigue', 'noch nicht', 'aujourd’hui']);
});

test('already-ready inference retains the watchdog and ordered fallback', async () => {
  const h = harness();
  const w = h.workers[0];
  const firstImportTimer = h.timers.values().next().value;
  const oldMessage = w.onmessage;
  w.emit('import_reply');
  w.emit('load_model_reply', 'Model successfully loaded');
  const first = h.caption({ final: 'slow English' });
  const second = h.caption({ final: 'français', ln: 'fr' });
  await tick();
  assert.deepEqual(finals(h), []);
  assert.equal(h.timers.size, 1);
  const watchdog = h.timers.values().next().value;
  assert.equal(watchdog.ms, 30000);
  watchdog.fn();
  await Promise.all([first, second]);
  assert.deepEqual(finals(h), ['slow English', 'français']);
  assert.equal(w.terminated, true);
  assert.deepEqual(h.workers[1].sent, [['import']]);
  firstImportTimer?.fn();
  oldMessage({ data: ['import_reply'] });
  assert.equal(h.workers[1].terminated, undefined);
  h.caption({ final: 'visible again', ln: 'en' });
  await tick();
  assert.equal(finals(h).at(-1), 'visible again');
  assert.deepEqual(h.workers[1].sent, [['import']]);
});

test('clear ignores an older reply without hiding new warmup captions', async () => {
  const h = harness();
  const w = h.workers[0];
  w.emit('import_reply');
  w.emit('load_model_reply', 'Model successfully loaded');
  const old = h.caption({ final: 'old' });
  const staleId = w.sent.at(-1)[4];
  h.caption({ final: '', c: true });
  h.caption({ final: 'neuer Text', ln: 'de' });
  w.emit('translate_reply', ['obsolete'], staleId);
  await old;
  await tick();
  assert.deepEqual(finals(h), ['', 'neuer Text']);
  assert.deepEqual(h.translations, []);
  w.emit('load_model_reply', 'Model successfully loaded');
  const newCaption = h.caption({ final: 'neues Wort', ln: 'de' });
  translated(w, 'nouveau mot');
  await newCaption;
  assert.deepEqual(finals(h), ['', 'neuer Text', 'nouveau mot']);
});

test('an import timeout retires the worker while original captions keep flowing', async () => {
  const statuses = [];
  const h = harness({ status: text => statuses.push(text) });
  const w = h.workers[0];
  const late = w.onmessage;
  await h.caption({ final: 'before' });
  const timer = h.timers.values().next().value;
  assert.equal(timer?.ms, 120000);
  await h.caption({ final: '', c: true });
  assert.equal(h.timers.values().next().value, timer);
  timer.fn();
  assert.equal(w.terminated, true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.workers.length, 1);
  assert.equal(statuses.at(-1), 'Local translation startup timed out');
  late({ data: ['import_reply'] });
  late({ data: ['load_model_reply', 'Model successfully loaded'] });
  await h.caption({ final: 'after' });
  assert.deepEqual(finals(h), ['before', '', 'after']);
  assert.deepEqual(w.sent, [['import']]);
  assert.deepEqual(h.translations, []);
});

test('import just before the deadline cancels it without limiting model download', async () => {
  const h = harness();
  const w = h.workers[0];
  const timer = h.timers.values().next().value;
  assert.equal(timer?.ms, 120000);
  w.emit('import_reply');
  assert.equal(h.timers.size, 0);
  timer.fn();  // Also harmless if the callback was already queued.
  assert.equal(w.terminated, undefined);
  await h.caption({ final: 'still downloading' });
  w.emit('load_model_reply', 'Model successfully loaded');
  const fresh = h.caption({ final: 'fresh' });
  translated(w, 'nouveau');
  await fresh;
  assert.deepEqual(finals(h), ['still downloading', 'nouveau']);
});

test('an import error clears its deadline and cannot restart a retired worker', async () => {
  const statuses = [];
  const h = harness({ status: text => statuses.push(text) });
  const w = h.workers[0];
  const timer = h.timers.values().next().value;
  const lateError = w.onerror;
  assert.equal(timer?.ms, 120000);
  w.emit('import_error');
  assert.equal(h.timers.size, 0);
  assert.equal(w.terminated, true);
  timer.fn();
  lateError();
  assert.deepEqual(statuses, ['Local translation unavailable']);
  await h.caption({ final: 'original' });
  assert.deepEqual(finals(h), ['original']);
  assert.equal(h.workers.length, 1);
});
