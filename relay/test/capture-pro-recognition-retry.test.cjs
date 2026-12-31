const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'capture-pro.html'), 'utf8');

function setup(mode) {
  const source = html.slice(html.indexOf('  function failRecognition(') < 0
    ? html.indexOf('  function startRecognition(')
    : html.indexOf('  function failRecognition('), html.indexOf('  function flushSegment('));
  const toggle = html.slice(html.indexOf("  document.getElementById('btnToggle').addEventListener"),
    html.indexOf("  document.getElementById('btnSettings').addEventListener"));
  const timers = new Map();
  const statuses = [];
  const instances = [];
  let id = 0;
  let starts = 0;
  let stops = 0;
  const button = { textContent: 'Start', classList: { add() {}, remove() {} },
    addEventListener(name, fn) { this.action = () => fn.call(this); } };
  const box = {
    mode, button, instances, statuses, clock: 1000, setRecStatus(type, status) { statuses.push(status); },
    window: mode === 'unsupported' ? {} : { SpeechRecognition: class {
      constructor() { if (box.mode === 'constructor') throw new Error('constructor'); instances.push(this); }
      start() { starts++; if (box.mode === 'start') throw new Error('start'); }
      stop() { stops++; }
    } },
    setTimeout(fn) { timers.set(++id, fn); return id; },
    clearTimeout(n) { timers.delete(n); }, flushSegment() {}, alert() {},
    Date: { now: () => box.clock }, document: { getElementById: () => button },
    sanitize: v => v, parseInt, elPauseMs: { value: '600' }, elInterm: {}, wsPublisher: null,
    startEpoch: null, saveKey: null, roomID: 'room', myLang: 'en-US',
    isPaused: false, isRunning: false, recRestartTimer: null, recognition: null,
    recBackoff: 700, silenceTimer: null, agg: { open: false, startMs: null, lastMs: null, text: '' }, lastStopMs: 0
  };
  vm.runInNewContext(source + toggle, box);
  return { box, button, instances, statuses, timers, starts: () => starts, stops: () => stops };
}

test('Capture Pro startup failures leave a working start action without a phantom session', () => {
  for (const [mode, label, status] of [
    ['unsupported', 'Start', /unavailable/], ['constructor', 'Retry', /initialize/], ['start', 'Retry', /Could not start/]
  ]) {
    const f = setup(mode);
    assert.doesNotThrow(f.button.action);
    assert.equal(f.button.textContent, label);
    assert.match(f.statuses.at(-1), status);
    assert.equal(f.box.saveKey, null);
    assert.equal(f.box.isRunning, false);
  }
});

test('Capture Pro keeps permission errors visible and starts again only when requested', () => {
  for (const error of ['not-allowed', 'service-not-allowed']) {
    const f = setup('ok');
    f.button.action();
    const old = f.instances[0];
    old.onstart();
    old.onerror({ error });
    old.onend();
    assert.equal(f.starts(), 1);
    assert.equal(f.timers.size, 0);
    assert.equal(f.button.textContent, 'Retry');
    assert.match(f.statuses.at(-1), /permission denied/);
    f.button.action();
    f.instances[1].onstart();
    old.onerror({ error });
    old.onend();
    assert.equal(f.starts(), 2);
    assert.equal(f.button.textContent, 'Pause');
    assert.equal(f.statuses.at(-1), 'listening');
  }
});

test('Capture Pro still restarts ordinary unexpected ends and preserves a Pause final', () => {
  const f = setup('ok');
  f.button.action();
  const current = f.instances[0];
  current.onstart();
  current.onend();
  assert.equal(f.timers.size, 1);
  const [id, callback] = f.timers.entries().next().value;
  f.timers.delete(id);
  callback();
  assert.equal(f.starts(), 2);
  f.button.action();
  assert.equal(f.stops(), 1);
  assert.equal(f.button.textContent, 'Resume');
  f.box.clock = 2000;
  const words = [{ transcript: 'last words' }];
  words.isFinal = true;
  current.onresult({ resultIndex: 0, results: [words] });
  assert.equal(f.box.agg.text, 'last words');
  current.onend();
  assert.equal(f.statuses.at(-1), 'paused');
});

test('Capture Pro starts its save clock only when the microphone actually starts', () => {
  const f = setup('ok');
  f.button.action();
  const denied = f.instances[0];
  assert.equal(f.box.saveKey, null);
  assert.equal(f.box.startEpoch, null);
  denied.onerror({ error: 'not-allowed' });
  denied.onend();
  denied.onstart();
  assert.equal(f.box.saveKey, null);
  assert.equal(f.box.startEpoch, null);

  f.box.clock = 4000;
  f.button.action();
  const granted = f.instances[1];
  assert.equal(f.box.saveKey, null);
  f.box.clock = 4500;
  granted.onstart();
  assert.equal(f.box.startEpoch, 4500);
  assert.equal(f.box.saveKey, 'transcription_room_4500');
  f.box.clock = 6000;
  granted.onstart();
  assert.equal(f.box.startEpoch, 4500);
  assert.equal(f.box.saveKey, 'transcription_room_4500');
});

test('Capture Pro ignores a late microphone start and final after cancelling first start', () => {
  const f = setup('ok');
  f.button.action();
  const cancelled = f.instances[0];
  f.button.action();
  const words = [{ transcript: 'stale words' }];
  words.isFinal = true;
  cancelled.onstart();
  cancelled.onresult({ resultIndex: 0, results: [words] });
  assert.equal(f.box.startEpoch, null);
  assert.equal(f.box.saveKey, null);
  assert.equal(f.box.agg.text, '');
  assert.equal(f.button.textContent, 'Resume');
});

test('Capture Pro keeps an existing transcript clock on a resumed microphone', () => {
  const f = setup('ok');
  f.box.startEpoch = 500;
  f.box.saveKey = 'transcription_room_existing';
  f.button.action();
  f.instances[0].onstart();
  assert.equal(f.box.startEpoch, 500);
  assert.equal(f.box.saveKey, 'transcription_room_existing');
});
