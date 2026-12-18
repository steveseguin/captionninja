const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const html = readFileSync(join(__dirname, '../../capture-pro.html'), 'utf8');
const source = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map(match => match[1]).join('\n');

function setup(savedCues) {
  let now = 1700000000000;
  let sequence = 0;
  const timers = new Map();
  const elements = new Map();
  const key = 'transcription_recovery-test_1699990000000';
  const data = new Map();
  const downloads = [];
  if (savedCues) data.set(key, JSON.stringify({ ts: now - 1000, cues: savedCues }));

  function element(id, tag = 'div') {
    if (elements.has(id)) return elements.get(id);
    const node = {
      tagName: tag.toUpperCase(), innerHTML: '', textContent: '', style: {}, children: [],
      value: id === 'pauseMs' ? '600' : id === 'lineLen' ? '42' : '',
      checked: false, classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(type, handler) { this[type] = handler; },
      appendChild(child) { this.children.push(child); },
      removeChild(child) { this.children = this.children.filter(node => node !== child); },
      remove() { this.removed = true; },
      press() { this.click?.(); }
    };
    if (tag === 'a') node.click = () => downloads.push(decodeURIComponent(node.href.split(',')[1]));
    elements.set(id, node);
    return node;
  }
  class Clock extends Date { static now() { return now; } }
  class Recognition { start() {} stop() {} }
  const ctx = {
    URL, URLSearchParams, Date: Clock, console,
    location: { href: 'https://caption.ninja/capture-pro.html?room=recovery-test', search: '?room=recovery-test' },
    history: { replaceState() {} },
    document: {
      URL: 'https://caption.ninja/capture-pro.html?room=recovery-test', body: element('body'),
      getElementById: element, querySelector: element,
      createElement: tag => element(Symbol(tag), tag), addEventListener() {}
    },
    localStorage: {
      ...(savedCues ? { [key]: data.get(key) } : {}),
      getItem: name => data.get(name) ?? null,
      setItem: (name, value) => data.set(name, value)
    },
    SpeechRecognition: Recognition, addEventListener() {}, setInterval() {},
    setTimeout(fn) { const id = ++sequence; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    createWSPublisher: () => ({ connect() {}, publish() {} })
  };
  ctx.window = ctx;
  vm.runInNewContext(source, ctx, { filename: 'capture-pro.html' });
  return {
    ctx, data, key, downloads,
    recover() { element('.toolbar').children.find(n => n.textContent === 'Recover last session').press(); },
    start() { element('btnToggle').press(); },
    result(text, final, elapsed) {
      now += elapsed;
      const result = Object.assign([{ transcript: text }], { isFinal: final });
      ctx.recognition.onresult({ resultIndex: 0, results: [result] });
    },
    flush() {
      assert.equal(timers.size, 1);
      const [id, fn] = [...timers][0];
      timers.delete(id);
      now += 600;
      fn();
    },
    download() { element('btnDownload').press(); }
  };
}

const old = { startMs: 1000, endMs: 12000, text: 'Recovered caption' };
for (const interim of [false, true]) {
  test('recovered cues remain before newly captured ' + (interim ? 'interim/final' : 'final-only') + ' speech', () => {
    const h = setup([old]);
    h.recover();
    h.start();
    if (interim) h.result('New', false, 100);
    h.result('New caption', true, interim ? 200 : 300);
    h.flush();
    h.download();
    assert.deepEqual(JSON.parse(h.data.get(h.key)).cues, [old, {
      startMs: interim ? 12100 : 12000, endMs: 12300, text: 'New caption'
    }]);
    assert.equal(h.downloads[0], '1\n00:00:01,000 --> 00:00:12,000\nRecovered caption\n\n2\n' +
      (interim ? '00:00:12,100' : '00:00:12,000') + ' --> 00:00:12,300\nNew caption\n\n');
    assert.ok(h.ctx.buildVtt().includes((interim ? '00:00:12.100' : '00:00:12.000') + ' --> 00:00:12.300'));
  });
}

test('a legacy snapshot with out-of-order cues is unchanged, but new speech follows the latest saved end', () => {
  const saved = [old, { startMs: 100, endMs: 300, text: 'Legacy appended cue' }];
  const h = setup(saved);
  h.recover();
  h.start();
  h.result('New caption', true, 300);
  h.flush();
  assert.deepEqual(JSON.parse(h.data.get(h.key)).cues,
    [...saved, { startMs: 12000, endMs: 12300, text: 'New caption' }]);
});

for (const saved of [undefined, []]) {
  test((saved ? 'empty recovery' : 'new capture') + ' still starts at zero', () => {
    const h = setup(saved);
    if (saved) h.recover();
    h.start();
    h.result('New', false, 100);
    h.result('New caption', true, 200);
    h.flush();
    h.download();
    assert.match(h.downloads[0], /00:00:00,100 --> 00:00:00,300/);
  });
}
