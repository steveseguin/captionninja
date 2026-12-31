const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const worker = fs.readFileSync(process.env.CAPTION_WORKER_FIXTURE || path.join(__dirname, "../../worker.js"), "utf8");
const start = worker.indexOf("const prepareAlignedMemoryFromBuffer");
const end = worker.indexOf("const translate = ", start);
assert.ok(start >= 0 && end > start);

function fixture(modernEngine, failAt) {
  const live = new Set();
  const deleted = [];
  const failure = new Error("injected construction failure");
  function resource(kind) {
    const item = { kind, delete() {
      assert.ok(live.delete(item), kind + " deleted twice");
      deleted.push(kind);
    }};
    live.add(item);
    return item;
  }
  let buffers = 0;
  const Module = {
    AlignedMemory: function (length) {
      const n = ++buffers;
      if (failAt === "allocate-vocab" && n === 3) throw failure;
      return Object.assign(resource("memory"), {
        size: () => length,
        getByteArrayView() {
          if (failAt === "copy-shortlist" && n === 2) return { set() { throw failure; } };
          return new Uint8Array(length);
        }
      });
    },
    AlignedMemoryList: function () {
      return Object.assign(resource("list"), { push_back() {
        if (failAt === "link-vocab") throw failure;
      }});
    },
    TranslationModel: function () {
      if (failAt === "model") throw failure;
      return resource("model");
    }
  };
  const service = resource("service");
  const translationModels = new Map();
  const files = { from: "en", to: "fr", modelBuffer: new ArrayBuffer(8),
    shortListBuffer: new ArrayBuffer(4), downloadedVocabBuffers: [new ArrayBuffer(2)] };
  const ctx = vm.createContext({ modernEngine, translationModels, Module, service, files, log() {} });
  vm.runInContext(worker.slice(start, end), ctx);
  return { run: () => vm.runInContext("constructTranslationModelInvolvingEnglish(Module, service, files)", ctx),
    release: () => vm.runInContext("releaseUnusedModels([])", ctx), live, deleted, failure, translationModels };
}

for (const stage of ["copy-shortlist", "allocate-vocab", "link-vocab", "model"]) {
  test("failed " + stage + " releases all owned modern resources", () => {
    const f = fixture(true, stage);
    assert.throws(f.run, error => error === f.failure);
    assert.equal(f.translationModels.size, 0);
    assert.deepEqual([...f.live].map(item => item.kind), []);
  });
}

test("legacy model failure leaves the shared service alive", () => {
  const f = fixture(false, "model");
  assert.throws(f.run, error => error === f.failure);
  assert.deepEqual([...f.live].map(item => item.kind), ["service"]);
});

test("successful model keeps its buffers until released", () => {
  const f = fixture(true);
  f.run();
  assert.equal(f.translationModels.size, 1);
  assert.equal(f.live.size, 6);
  f.release();
  assert.equal(f.live.size, 0);
  assert.deepEqual(f.deleted, ["model", "list", "memory", "memory", "memory", "service"]);
});
