'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

const page = readFileSync(join(__dirname, '../../transcript.html'), 'utf8');
const start = page.indexOf('    let socket; let counter=0;');
const end = page.indexOf('    // Sections state', start);
assert.ok(start >= 0 && end > start);
const script = page.slice(start, end);

function fixture() {
  const sockets = [], timers = [];
  let now = 0;
  class WebSocket {
    static CLOSING = 2;
    readyState = 0;
    sent = [];
    constructor(url) {
      assert.equal(url, 'wss://api.caption.ninja:443');
      sockets.push(this);
    }
    send(value) {
      if (this.readyState !== 1) throw new Error('not open');
      this.sent.push(JSON.parse(value));
    }
    open() { this.readyState = 1; this.onopen(); }
    close() { this.readyState = 3; this.onclose(); }
  }
  const context = {
    WebSocket, roomID: 'offline-room', urlParams: new URLSearchParams('label=Speaker'),
    Date: {now: () => now},
    setTimeout(fn, delay) { timers.push({fn, time: now + delay}); }
  };
  runInNewContext(script, context);
  function advance(time) {
    for (;;) {
      timers.sort((a, b) => a.time - b.time);
      if (!timers.length || timers[0].time > time) break;
      const timer = timers.shift();
      now = timer.time;
      timer.fn();
    }
    now = time;
  }
  return {sockets, advance, caption: context.sendCaptionFinal, control: context.sendRollControl};
}

test('an error and close cannot displace the working replacement publisher', () => {
  const {sockets, advance, caption, control} = fixture();
  sockets[0].open();
  sockets[0].readyState = 3;
  sockets[0].onerror();
  sockets[0].onclose();
  // The old page made replacements after both the close and error delays.
  advance(1000);
  if (sockets[1]) sockets[1].open();
  advance(2000);
  if (sockets[1].readyState === 0) sockets[1].open();
  caption('still connected');
  control('pause');
  assert.deepEqual(sockets[1].sent, [
    {join: 'offline-room'},
    {msg: true, final: 'still connected', id: 1, label: 'Speaker'},
    {roll: true, action: 'pause', room: 'offline-room', ts: 2000}
  ]);
  assert.equal(sockets.length, 2);
});

test('former socket events cannot rejoin or schedule another connection', () => {
  const {sockets, advance, caption} = fixture();
  const former = sockets[0];
  former.open();
  former.close();
  advance(1000);
  sockets[1].open();
  former.onopen();
  former.onerror();
  former.onclose();
  advance(5000);
  caption('current');
  assert.equal(sockets.length, 2);
  assert.deepEqual(sockets[1].sent, [{join: 'offline-room'},
    {msg: true, final: 'current', id: 1, label: 'Speaker'}]);
});

test('error-only retirement closes the socket and sends no offline replay', () => {
  const {sockets, advance, caption, control} = fixture();
  sockets[0].open();
  sockets[0].onerror();
  assert.equal(sockets[0].readyState, 3);
  caption('offline');
  control('pause');
  advance(2000);
  assert.equal(sockets.length, 2);
  sockets[1].open();
  caption('live');
  control('speed', {speed: 2});
  assert.deepEqual(sockets[1].sent, [
    {join: 'offline-room'},
    {msg: true, final: 'live', id: 2, label: 'Speaker'},
    {roll: true, action: 'speed', room: 'offline-room', ts: 2000, speed: 2}
  ]);
});
