const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
function extract(from, to) {
  const first = page.indexOf(from);
  const last = page.indexOf(to, first + from.length);
  assert.ok(first >= 0 && last > first, from);
  return page.slice(first, last);
}
const production = [
  extract('function sanitize(', 'var generateRandomString'),
  extract('function formatSrtTime(', 'var counter=0;'),
  extract('function setup() {', 'if (streamerbotEnabled) {')
].join('\n');

function fixture(options = {}) {
  let now = 100000;
  let nextTimer = 1;
  const timers = new Map(), packets = [], nodes = {};
  const node = () => ({ innerHTML: '', appendChild() {}, classList: { remove() {} } });
  function advance(amount) {
    const end = now + amount;
    for (;;) {
      const first = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!first || first[1].at > end) break;
      timers.delete(first[0]);
      now = first[1].at;
      first[1].fn();
    }
    now = end;
  }
  class SpeechRecognition {
    start() { this.onstart(); }
    abort() {}
  }
  const c = vm.createContext({
    document: {
      getElementById: id => id === 'stream-security-warning' ? null : (nodes[id] ??= node()),
      createElement: node, querySelector: () => node()
    },
    window: { SpeechRecognition }, toggleButton: node(), label: 'speaker', myLang: 'en',
    recognition: null, recognitionBusy: false, remoteCaptureEnabled: false, isPaused: false,
    silenceTimer: null, pendingInterim: '', firstResultTimeoutMs: 800, autoFinalMs: 0,
    autoSplit: false, maxWords: 0, maxChars: 0, counter: 0, ends: 0, startd: false,
    timestamp_start: null, timestamp_intern: null, srtCues: [], srtFile: '', lastStopMs: 0,
    MIN_CUE_MS: 100, roomID: 'offline-fixture', console: { log() {}, error(error) { throw error; } },
    publishCaption: p => packets.push(p), detectTextDirection: () => 'ltr', applyTextRules: s => s,
    setStorage() {}, alert() {}, Date: { now: () => now },
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: id => timers.delete(id), ...options
  });
  vm.runInContext(production + '\nsetup();', c);
  return {
    c, advance, nodes, packets,
    result(index, ...values) {
      c.recognition.onresult({
        resultIndex: index,
        results: values.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))
      });
    },
    finals: () => packets.filter(p => 'final' in p).map(p => p.final),
    saved: () => c.srtFile.split('\n').filter(line => line.startsWith('>> ')).map(line => line.slice(3))
  };
}
const interim = text => [text, false];
const final = text => [text, true];
function expectFinals(f, expected) {
  assert.deepEqual(f.finals(), expected, 'published finals');
  assert.deepEqual(f.saved(), expected, 'exported SRT cues');
}
function begin(f, text) {
  f.result(0, interim(text));
  f.advance(800);
  expectFinals(f, [text]);
}

test('a late final publishes and saves only its new words', () => {
  const f = fixture();
  begin(f, 'hello');
  f.result(0, final('hello world'));
  expectFinals(f, ['hello', 'world']);
  assert.deepEqual(f.packets.filter(p => 'final' in p).map(p => p.id), [0, 1]);
  assert.match(f.nodes.output.innerHTML, />world<\/span>/);
  assert.doesNotMatch(f.nodes.output.innerHTML, />hello world<\/span>/);
});

test('growing interim and second timeout preserve the already-emitted prefix', () => {
  const f = fixture();
  begin(f, 'hello');
  f.result(0, interim('hello world'));
  assert.equal(f.packets.at(-1).interm, 'world');
  f.advance(800);
  f.result(0, final('hello world again'));
  expectFinals(f, ['hello', 'world', 'again']);
});

test('growing interim can be confirmed without a second timeout', () => {
  const f = fixture();
  begin(f, 'hello');
  f.result(0, interim('hello world'));
  f.result(0, final('hello world'));
  f.advance(1000);
  expectFinals(f, ['hello', 'world']);
});

test('retreat to the published text clears the pending continuation and its timer', () => {
  const f = fixture();
  begin(f, 'hello');
  f.result(0, interim('hello world'));
  f.result(0, final('hello'));
  f.advance(1000);
  expectFinals(f, ['hello']);
  assert.equal(f.nodes.interm.innerHTML, '');
});

test('a withdrawn result slot does not influence its later reuse', () => {
  const f = fixture();
  begin(f, 'hello');
  f.result(0, interim('hello world'));
  f.result(0);
  f.advance(1000);
  f.result(0, final('hello again'));
  expectFinals(f, ['hello', 'hello again']);
});

test('identical finals are still suppressed without consuming a separate result', () => {
  const f = fixture();
  begin(f, 'hello');
  f.result(0, final('hello'));
  f.result(1, final('hello'), final('hello world'));
  expectFinals(f, ['hello', 'hello world']);
});

test('a fresh recognition session does not inherit the timed result', () => {
  const f = fixture();
  begin(f, 'hello');
  f.c.recognition.onstart();
  f.result(0, final('hello world'));
  expectFinals(f, ['hello', 'hello world']);
});

test('corrections, casing and word interiors are not trimmed', () => {
  for (const [provisional, confirmed] of [
    ['hell', 'hello world'], ['Hello', 'hello world'], ['hello', 'hello, world'],
    ['helo', 'hello world']
  ]) {
    const f = fixture();
    begin(f, provisional);
    f.result(0, final(confirmed));
    expectFinals(f, [provisional, confirmed]);
  }
});

test('explicit preview formatting still uses the existing full-final behavior', () => {
  for (const options of [{ autoSplit: true }, { maxChars: 20 }, { maxWords: 2 }]) {
    const f = fixture(options);
    begin(f, 'hello');
    f.result(0, final('hello world'));
    expectFinals(f, ['hello', 'hello world']);
  }
});
