const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const test = require("node:test");

const worker = fs.readFileSync(process.env.CAPTION_MODEL_WORKER_FIXTURE || path.join(__dirname, "../../worker.js"), "utf8");
const start = worker.indexOf("const downloadAsArrayBuffer =");
const end = worker.indexOf("// This function constructs", start);
assert.ok(start >= 0 && end > start);
const fetcher = worker.slice(start, end);
const good = Uint8Array.of(10, 20).buffer;
const corrupt = Uint8Array.of(20, 10).buffer;
const url = "https://model.invalid/weights";
const turn = () => new Promise(resolve => setImmediate(resolve));

async function fixture({hold, cachedBytes = good, networkBytes = good, rejectOpen = false} = {}) {
  const sha = Buffer.from(await webcrypto.subtle.digest("SHA-256", good)).toString("hex");
  const events = [], timers = new Map();
  let id = 0, late;
  const gate = new Promise(resolve => { late = resolve; });
  const cache = {
    async match() {
      events.push("match");
      if (hold === "match") await gate;
      return {async arrayBuffer() {
        events.push("read");
        if (hold === "read") await gate;
        return cachedBytes;
      }};
    },
    async delete() { events.push("delete"); },
    async put(key, response) {
      assert.equal(key, url);
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array(good));
      events.push("put");
    },
  };
  const context = vm.createContext({
    AbortController, Response, url,
    crypto: {subtle: {async digest(algorithm, buffer) {
      events.push("hash");
      if (hold === "hash" && buffer === cachedBytes) await gate;
      return webcrypto.subtle.digest(algorithm, buffer);
    }}},
    asset: {size: good.byteLength, expectedSha256Hash: sha},
    caches: {async open() {
      events.push("open");
      if (rejectOpen) throw new Error("storage unavailable");
      if (hold === "open") await gate;
      return cache;
    }},
    async fetch(_key, {signal}) {
      assert.equal(signal.aborted, false);
      assert.ok([...timers.values()].some(timer => timer.delay === 120000));
      events.push("fetch");
      return {ok: true, arrayBuffer: async () => networkBytes};
    },
    getRemoteFallbackURL: () => null,
    setTimeout(callback, delay) {
      timers.set(++id, {callback, delay});
      return id;
    },
    clearTimeout(timer) { timers.delete(timer); },
  });
  vm.runInContext(fetcher, context);
  return {
    load: () => vm.runInContext("downloadAsArrayBuffer(url, asset)", context),
    expire() {
      const entry = [...timers].find(([, timer]) => timer.delay === 5000);
      assert.ok(entry, "the optional cache must have its own deadline");
      timers.delete(entry[0]);
      entry[1].callback();
    },
    late, timers, events,
  };
}

for (const hold of ["open", "match", "read", "hash"]) {
  test("a stalled cache " + hold + " cannot block an independently timed fetch", async () => {
    const f = await fixture({hold, cachedBytes: corrupt});
    const loading = f.load();
    await turn();
    assert.equal(f.events.at(-1), hold);
    assert.ok(!f.events.includes("fetch"));
    try {
      f.expire();
      assert.equal(await loading, good);
      assert.equal(f.events.filter(x => x === "fetch").length, 1);
      assert.equal(f.timers.size, 0);
    } finally {
      f.late();
      await loading;
    }
    await turn();
    assert.ok(!f.events.includes("delete"));
    assert.equal(f.events.filter(x => x === "put").length, hold === "open" ? 0 : 1);
    if (hold === "open") assert.ok(!f.events.includes("match"));
    if (hold === "match") assert.ok(!f.events.includes("read"));
  });
}

test("a matching verified cache hit still avoids a network request", async () => {
  const f = await fixture();
  assert.equal(await f.load(), good);
  assert.deepEqual(f.events, ["open", "match", "read", "hash"]);
  assert.equal(f.timers.size, 0);
});

test("corrupt cached bytes are replaced only by verified downloaded bytes", async () => {
  const f = await fixture({cachedBytes: corrupt});
  assert.equal(await f.load(), good);
  await turn();
  assert.deepEqual(f.events, ["open", "match", "read", "hash", "fetch", "hash", "put"]);
  const g = await fixture({cachedBytes: corrupt, networkBytes: corrupt});
  await assert.rejects(g.load(), /verification failed/);
  assert.deepEqual(g.events, ["open", "match", "read", "hash", "fetch", "hash"]);
});

test("a storage error falls back immediately and clears the cache deadline", async () => {
  const f = await fixture({rejectOpen: true});
  assert.equal(await f.load(), good);
  assert.deepEqual(f.events, ["open", "fetch", "hash"]);
  assert.equal(f.timers.size, 0);
});
