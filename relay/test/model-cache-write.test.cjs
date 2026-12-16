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
const url = "https://model.invalid/test";
const buffer = Uint8Array.of(41, 42, 43).buffer;
const wrong = Uint8Array.of(1, 2, 3).buffer;
const turn = () => new Promise(resolve => setImmediate(resolve));

async function fixture({cacheHit, put, network = buffer} = {}) {
  const digest = Buffer.from(await webcrypto.subtle.digest("SHA-256", buffer)).toString("hex");
  const puts = [], fetches = [], deletes = [];
  const context = vm.createContext({
    AbortController, Response, crypto: webcrypto, setTimeout, clearTimeout,
    getRemoteFallbackURL: () => null,
    fetch: async key => {
      fetches.push(key);
      return {ok: true, arrayBuffer: async () => network};
    },
    caches: {open: async () => ({
      match: async () => cacheHit && {arrayBuffer: async () => cacheHit},
      delete: async key => deletes.push(key),
      put(key, response) {
        puts.push({key, response});
        return put ? put() : Promise.resolve();
      },
    })},
    url, asset: {size: buffer.byteLength, expectedSha256Hash: digest},
  });
  vm.runInContext(fetcher, context);
  return {load: () => vm.runInContext("downloadAsArrayBuffer(url, asset)", context), puts, fetches, deletes};
}

test("verified asset is returned while its cache write is still pending", async () => {
  let release, began;
  const blocked = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { began = resolve; });
  const f = await fixture({put() { began(); return blocked; }});
  const load = f.load();
  let result;
  load.then(value => { result = value; });
  try {
    await writing;
    await turn();
    assert.equal(result, buffer);
    assert.equal(f.puts[0].key, url);
    assert.deepEqual(new Uint8Array(await f.puts[0].response.arrayBuffer()), new Uint8Array(buffer));
  } finally {
    release();
    await load;
  }
});

test("failed optional cache writes do not reject the verified model", async () => {
  for (const put of [() => Promise.reject(new Error("quota")), () => { throw new Error("cache unavailable"); }]) {
    const f = await fixture({put});
    assert.equal(await f.load(), buffer);
    await turn();
    assert.equal(f.puts.length, 1);
  }
});

test("valid cached asset is checked and used without a network fetch or write", async () => {
  const f = await fixture({cacheHit: buffer});
  assert.equal(await f.load(), buffer);
  assert.deepEqual(f.fetches, []);
  assert.deepEqual(f.puts, []);
});

test("corrupt cached and network assets are never accepted or written", async () => {
  const f = await fixture({cacheHit: wrong, network: wrong});
  await assert.rejects(f.load(), /verification failed/);
  assert.deepEqual(f.deletes, [url]);
  assert.deepEqual(f.fetches, [url]);
  assert.deepEqual(f.puts, []);
});
