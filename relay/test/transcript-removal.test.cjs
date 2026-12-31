const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function page() {
  const html = fs.readFileSync(path.join(__dirname, '../../transcript.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elements = new Map(), timers = new Map(), sent = [];
  let now = 0, timerId = 0, confirmed = true;
  function element() {
    return {
      value: '', checked: false, textContent: '', innerText: '', children: [],
      appendChild(child) { this.children.push(child); },
      set innerHTML(value) { this.children = []; },
      get innerHTML() { return ''; }
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  for (const match of html.matchAll(/<input\b([^>]+)>/g)) {
    const id = match[1].match(/\bid="([^"]+)"/);
    if (!id) continue;
    const value = match[1].match(/\bvalue="([^"]*)"/);
    get(id[1]).value = value ? value[1] : '';
    get(id[1]).checked = /\bchecked\b/.test(match[1]);
  }
  get('controlRoll').checked = true;
  const location = new URL('https://caption.example/transcript.html?room=offline-test');
  const context = vm.createContext({
    URL, URLSearchParams,
    window: { location, history: { pushState() {} }, open() {} },
    document: { getElementById: get, createElement: element },
    localStorage: { getItem() { return null; }, setItem() {} },
    navigator: { clipboard: { writeText() { return Promise.resolve(); } } },
    confirm() { return confirmed; }, alert() {}, prompt() {},
    Date: class extends Date { static now() { return now; } },
    WebSocket: class { send(raw) { sent.push(JSON.parse(raw)); } },
    setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  vm.runInContext(script, context, { filename: 'transcript.html' });
  return {
    get,
    click(id) { get(id).onclick.call(get(id)); },
    setText(text) { get('textInput').value = text; get('textInput').oninput(); },
    select(index) { get('sectionList').children[index].onclick({ target: { tagName: 'DIV' } }); },
    remove(index) { get('sectionList').children[index].children[1].children[3].onclick(); },
    confirm(value) { confirmed = value; },
    advance(ms) {
      const end = now + ms;
      let guard = 0;
      while (true) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next || next[1].at > end) break;
        assert.ok(++guard < 1000, 'timer loop must finish');
        timers.delete(next[0]); now = next[1].at; next[1].fn();
      }
      now = end;
    },
    captions() { return sent.filter(item => item.msg).map(item => item.final); },
    controls() { return sent.filter(item => item.roll).map(item => item.action); },
    pending() { return timers.size; }
  };
}

function started({ all = false, second = false } = {}) {
  const p = page();
  p.setText('Alpha. Bravo. Cedar.');
  if (second) {
    p.click('addSection'); p.setText('Delta. Eagle.'); p.select(0);
  }
  p.click(all ? 'playAll' : 'playCurrent');
  assert.deepEqual(p.captions(), ['Alpha.']);
  return p;
}

test('Clear All stops current playback, timer and roll once', () => {
  const p = started();
  p.click('clearAll');
  assert.equal(p.pending(), 0);
  p.advance(20000); p.click('clearAll');
  assert.deepEqual(p.captions(), ['Alpha.']);
  assert.deepEqual(p.controls(), ['load', 'play', 'stop']);
  assert.equal(p.get('sectionList').children.length, 0);
  assert.equal(p.get('status').innerText, 'No section');
});

test('Clear All during play-all does not play a later section', () => {
  const p = started({ all: true, second: true });
  p.click('clearAll'); p.advance(20000);
  assert.deepEqual(p.captions(), ['Alpha.']);
  assert.deepEqual(p.controls(), ['load', 'play', 'stop']);
});

test('clearing paused playback resets Pause and cannot resume old captions', () => {
  const p = started();
  p.click('pauseBtn'); p.click('clearAll');
  assert.equal(p.get('pauseBtn').textContent, 'Pause');
  p.click('pauseBtn'); p.click('restartBtn'); p.advance(20000);
  assert.deepEqual(p.captions(), ['Alpha.']);
  assert.deepEqual(p.controls(), ['load', 'play', 'pause', 'stop']);
});

test('deleting the playing section stops even when another section is selected', () => {
  const p = started({ all: true, second: true });
  p.select(1); p.remove(0);
  assert.equal(p.pending(), 0);
  p.advance(20000);
  assert.deepEqual(p.captions(), ['Alpha.']);
  assert.deepEqual(p.controls(), ['load', 'play', 'stop']);
  assert.equal(p.get('textInput').value, 'Delta. Eagle.');
});

test('deleting an inactive section leaves current playback running', () => {
  const p = started({ all: true, second: true });
  p.remove(1); p.advance(20000);
  assert.deepEqual(p.captions(), ['Alpha.', 'Bravo.', 'Cedar.']);
  assert.deepEqual(p.controls(), ['load', 'play', 'stop']);
});

test('cancelling a destructive confirmation preserves playback', () => {
  const p = started();
  p.confirm(false); p.click('clearAll'); p.remove(0); p.advance(20000);
  assert.deepEqual(p.captions(), ['Alpha.', 'Bravo.', 'Cedar.']);
  assert.deepEqual(p.controls(), ['load', 'play', 'stop']);
  assert.equal(p.get('sectionList').children.length, 1);
});

test('new section can play normally after a confirmed clear', () => {
  const p = started();
  p.click('clearAll'); p.click('addSection'); p.setText('Delta. Eagle.');
  p.click('playCurrent'); p.advance(20000);
  assert.deepEqual(p.captions(), ['Alpha.', 'Delta.', 'Eagle.']);
  assert.deepEqual(p.controls(), ['load', 'play', 'stop', 'load', 'play', 'stop']);
  assert.equal(p.pending(), 0);
});
