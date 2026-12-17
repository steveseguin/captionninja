const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const worker = fs.readFileSync(process.env.CAPTION_REGISTRY_WORKER || path.join(__dirname, "../../worker.js"), "utf8");
const local = "/captions/models";
const shared = "/models";
const remote = "https://googlestorage.vdo.workers.dev/corsproxy/?apiurl=";
const v = root => root + "/latest.txt";
const registry = root => root + "/test/registry.json";
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(routes, subpath = "/captions") {
  const requests = [], replies = [], timers = new Map();
  let now = 0, id = 0;
  const ctx = vm.createContext({
    URL, AbortController, self: { location: { href: "https://test.invalid" + subpath + "/worker.js" } },
    console: { debug() {}, warn() {}, error() {} },
    setTimeout(fn, ms) { timers.set(++id, { fn, at: now + ms }); return id; },
    clearTimeout(k) { timers.delete(k); },
    importScripts() {},
    loadBergamotRuntime: async () => ({ module: {}, modern: true }),
    postMessage: reply => replies.push(JSON.parse(JSON.stringify(reply))),
    fetch: async (url, { signal } = {}) => {
      requests.push({ url, signal });
      const route = routes[url];
      if (route === "hang") return hang(signal);
      if (!route) return { ok: false, status: 404 };
      return { ok: true, text: () => route === "hang-body" ? hang(signal) : Promise.resolve("test"),
        json: () => route === "hang-body" ? hang(signal) : Promise.resolve({ ende: {} }) };
    },
  });
  vm.runInContext(worker, ctx, { filename: "worker.js" });
  return {
    requests, replies, timers,
    start: () => vm.runInContext('onmessage({data:["import"]}); translationTasks', ctx),
    async advance(ms) {
      now += ms;
      for (const [k,t] of [...timers]) if (t.at <= now) { timers.delete(k); t.fn(); }
      await flush();
    },
  };
}

function hang(signal) {
  return new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

for (const stall of ["request", "version body", "registry body"]) {
  test("stalled " + stall + " falls back to the shared root within 25 seconds", async () => {
    const f = fixture({
      [v(local)]: stall === "request" ? "hang" : stall === "version body" ? "hang-body" : true,
      [registry(local)]: "hang-body",
      [v(shared)]: true, [registry(shared)]: true,
    });
    f.start();
    await f.advance(0);
    assert.deepEqual(f.requests.map(r => r.url), stall === "registry body" ? [v(local), registry(local)] : [v(local)]);
    await f.advance(24999);
    assert.deepEqual(f.replies, []);
    await f.advance(1);
    assert.equal(f.requests[0].signal?.aborted, true);
    assert.deepEqual(f.requests.slice(-2).map(r => r.url), [v(shared), registry(shared)]);
    assert.deepEqual(f.replies, [["import_reply", { ende: {} }, "test"]]);
    assert.equal(f.timers.size, 0);
  });
}

test("all three stalled roots give a single import error and leave no timers", async () => {
  const f = fixture({ [v(local)]: "hang", [v(shared)]: "hang", [v(remote)]: "hang" });
  f.start();
  await f.advance(0);
  for (let i = 0; i < 2; i++) {
    await f.advance(25000);
    assert.deepEqual(f.replies, []);
  }
  await f.advance(25000);
  assert.deepEqual(f.requests.map(r => r.url), [v(local), v(shared), v(remote)]);
  assert.ok(f.requests.every(r => r.signal?.aborted));
  assert.deepEqual(f.replies, [["import_error"]]);
  assert.equal(f.timers.size, 0);
});

test("healthy local registry keeps precedence and cancels its deadline", async () => {
  const f = fixture({ [v(local)]: true, [registry(local)]: true, [v(shared)]: true });
  await f.start();
  assert.deepEqual(f.requests.map(r => r.url), [v(local), registry(local)]);
  assert.deepEqual(f.replies, [["import_reply", { ende: {} }, "test"]]);
  assert.equal(f.timers.size, 0);
  await f.advance(25000);
  assert.ok(f.requests.every(r => !r.signal?.aborted));
});

test("root-level installs still deduplicate the two local routes", async () => {
  const f = fixture({ [v(remote)]: true, [registry(remote)]: true }, "");
  await f.start();
  assert.deepEqual(f.requests.map(r => r.url), [v(shared), v(remote), registry(remote)]);
  assert.deepEqual(f.replies, [["import_reply", { ende: {} }, "test"]]);
  assert.equal(f.timers.size, 0);
});
