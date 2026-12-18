'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

const html = readFileSync(join(__dirname, '../../overlay_roll.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function fixture() {
  const sockets = [], timers = [];
  function element() {
    return {
      children: [], clientHeight: 100, style: {setProperty() {}},
      set innerHTML(value) { assert.equal(value, ''); this.children.length = 0; },
      appendChild(node) { this.children.push(node); }
    };
  }
  const content = element();
  const document = {
    documentElement: element(),
    getElementById: id => id === 'content' ? content : element(),
    createElement: element
  };
  class WebSocket {
    static CLOSING = 2;
    readyState = 0;
    sent = [];
    constructor(url) {
      assert.equal(url, 'wss://api.caption.ninja:443');
      sockets.push(this);
    }
    send(json) { this.sent.push(JSON.parse(json)); }
    open() { this.readyState = 1; this.onopen(); }
    close() { this.readyState = 3; this.onclose(); }
    receive(data) { this.onmessage({data: JSON.stringify(data)}); }
  }
  runInNewContext(script, {
    window: {URLSearchParams, location: {search: '?room=unit-test'}, addEventListener() {}},
    document, URLSearchParams, WebSocket, requestAnimationFrame() {},
    setTimeout(fn, ms) { timers.push({fn, ms}); }
  });
  function openScheduled() {
    for (const {fn} of timers.splice(0)) {
      fn();
      sockets.at(-1).open();
    }
  }
  return {sockets, timers, openScheduled,
    lines: () => content.children.filter(node => node.className === 'line').map(node => node.textContent)};
}

test('one error followed by close rejoins once and renders one delivery', () => {
  const {sockets, timers, openScheduled, lines} = fixture();
  const first = sockets[0];
  first.open();
  first.readyState = 3; // A browser can report error and then close for a failed connection.
  first.onerror();
  first.onclose();
  openScheduled();
  for (const socket of sockets.slice(1)) socket.receive({final: 'one caption'});
  assert.deepEqual(lines(), ['one caption']);
  assert.equal(sockets.length, 2);
  assert.deepEqual(sockets[1].sent, [{join: 'unit-test'}]);
  assert.equal(timers.length, 0);
});

test('an error without a close notification retires the old connection', () => {
  const {sockets, timers, openScheduled} = fixture();
  const first = sockets[0];
  first.open();
  first.onerror();
  first.onerror();
  assert.equal(first.readyState, 3);
  assert.deepEqual(timers.map(timer => timer.ms), [1500]);
  openScheduled();
  assert.equal(sockets.length, 2);
  assert.deepEqual(sockets[1].sent, [{join: 'unit-test'}]);
});

test('a clean close retries once and late callbacks cannot touch the new connection', () => {
  const {sockets, timers, openScheduled, lines} = fixture();
  const first = sockets[0];
  first.open();
  first.close();
  assert.deepEqual(timers.map(timer => timer.ms), [1000]);
  openScheduled();
  first.onopen();
  first.receive({roll: true, action: 'load', text: 'obsolete script'});
  first.receive({final: 'obsolete caption'});
  first.onerror();
  first.onclose();
  const active = sockets[1];
  active.receive({interm: 'preview'});
  active.receive({final: 'same words'});
  active.receive({final: 'same words'});
  assert.deepEqual(active.sent, [{join: 'unit-test'}]);
  assert.deepEqual(lines(), ['same words', 'same words']);
  assert.equal(timers.length, 0);
});

test('teleprompter control still renders scripts after reconnect', () => {
  const {sockets, openScheduled, lines} = fixture();
  sockets[0].open();
  sockets[0].close();
  openScheduled();
  sockets[1].receive({roll: true, action: 'load', text: 'line one\nline two'});
  sockets[1].receive({final: 'do not append live captions in controlled mode'});
  assert.deepEqual(lines(), ['line one', 'line two']);
});
