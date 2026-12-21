// MPL-2.0. Exercise the browser subscriber without a WebSocket stack or a relay.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');

function fixture(source) {
  let time = 0, timerId = 0;
  const timers = new Map(), sockets = [], states = [], captions = [];
  const relay = {
    url: () => 'wss://fixture.invalid',
    join: (room, role) => ({join: room, role})
  };
  class FakeWebSocket {
    constructor(url) {
      assert.equal(url, 'wss://fixture.invalid');
      this.sent = [];
      sockets.push(this);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    open() { this.onopen(); }
    message(data) { this.onmessage({data: JSON.stringify(data)}); }
    close(code = 1000, reason = '') { this.onclose?.({code, reason}); }
  }
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, source), 'utf8'), {
    window: {CaptionRelay: relay}, WebSocket: FakeWebSocket,
    setTimeout(callback, delay) {
      timers.set(++timerId, {callback, due: time + delay});
      return timerId;
    },
    clearTimeout(id) { timers.delete(id); }
  }, {filename: source});
  const client = relay.subscribe({
    room: 'fixture',
    onState: state => states.push(state),
    onCaption: caption => captions.push(caption.final)
  });
  function tick(ms) {
    const end = time + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      timers.delete(next[0]);
      time = next[1].due;
      next[1].callback();
    }
    time = end;
  }
  const socket = () => sockets.at(-1);
  const ack = next => socket().message({joined: 'fixture', role: 'read', protocol: 2, epoch: 'epoch', next});
  const caption = (sequence, final) => socket().message({final, relay: {epoch: 'epoch', sequence}});
  return {socket, sockets, states, captions, client, ack, caption, tick};
}

for (const source of ['private-relay-client.js', 'caption-local/private-relay-client.js']) {
  test(source + ' retries a join timeout', () => {
    const f = fixture(source);
    f.socket().close(1008, 'Join timeout');
    assert.deepEqual(f.states, ['connecting', 'reconnecting']);
    f.tick(499);
    assert.equal(f.sockets.length, 1);
    f.tick(1);
    assert.equal(f.sockets.length, 2);
    f.socket().open();
    assert.deepEqual(f.socket().sent[0], {join: 'fixture', role: 'read', protocol: 2});
    f.ack(1);
    assert.equal(f.states.at(-1), 'connected');
  });

  test(source + ' keeps its cursor through a timed out rejoin', () => {
    const f = fixture(source);
    f.socket().open();
    f.ack(1);
    f.caption(1, 'first');
    f.socket().close(1006);
    f.tick(500);
    f.socket().open();
    assert.deepEqual(f.socket().sent[0].cursor, {epoch: 'epoch', sequence: 1});
    f.socket().close(1008, 'Join timeout');
    f.tick(999);
    assert.equal(f.sockets.length, 2);
    f.tick(1);
    assert.equal(f.sockets.length, 3);
    f.socket().open();
    assert.deepEqual(f.socket().sent[0].cursor, {epoch: 'epoch', sequence: 1});
    f.ack(2);
    f.caption(1, 'duplicate');
    f.caption(2, 'second');
    assert.deepEqual(f.captions, ['first', 'second']);
  });

  test(source + ' stops on other policy closes', () => {
    for (const reason of ['Join denied', 'Invalid cursor', 'Unsupported protocol', '']) {
      const f = fixture(source);
      f.socket().close(1008, reason);
      f.tick(60_000);
      assert.deepEqual(f.states, ['connecting', 'denied']);
      assert.equal(f.sockets.length, 1);
    }
  });

  test(source + ' retries capacity closes and honors manual disconnect', () => {
    const f = fixture(source);
    f.socket().close(1013, 'Room capacity');
    f.tick(500);
    assert.equal(f.sockets.length, 2);
    f.socket().close(1013, 'Room capacity');
    f.client.disconnect();
    f.tick(60_000);
    assert.equal(f.sockets.length, 2);
  });
}
