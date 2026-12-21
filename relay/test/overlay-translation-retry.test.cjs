const { strict: assert } = require("node:assert");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.resolve(__dirname, "../../overlay-translation.js"), "utf8");

function fixture() {
  let time = 0;
  let worker;
  const commands = [];
  const captions = [];
  class FakeWorker {
    constructor() { worker = this; }
    postMessage(message) { commands.push(message); }
    emit(message) { this.onmessage({ data: message }); }
    terminate() {}
  }
  const translator = vm.runInNewContext(source + "\ncreateOverlayTranslator;", {
    window: { Worker: FakeWorker },
    Worker: FakeWorker,
    performance: { now: () => time },
    // Inference has its existing watchdog; model retries must not use a timer.
    setTimeout: () => 1,
    clearTimeout() {},
    console,
  });
  const handle = translator(new URLSearchParams("fromlang=en&forcelocal"), "fr", {
    status() {},
    onCaption: caption => captions.push(caption.final || caption.interm),
  });
  worker.emit(["import_reply", {}]);
  return {
    commands,
    captions,
    setClock: nextTime => { time = nextTime; },
    feed: (text, language = "en", interim = false) => handle({ [interim ? "interm" : "final"]: text, ln: language }),
    loads: () => commands.filter(message => message[0] === "load_model").map(message => message.slice(1, 3).join(":")),
    inferences: () => commands.filter(message => message[0] === "translate"),
    fail: () => worker.emit(["load_model_reply", "Model loading failed"]),
    ready: () => worker.emit(["load_model_reply", "Model successfully loaded"]),
    reply(result) {
      const latest = this.inferences().at(-1);
      assert.ok(latest, "caption should enter the worker");
      worker.emit(["translate_reply", result ? [result] : "", latest[4]]);
    },
  };
}

async function feedWithoutModel(f, text, language, interim) {
  const before = f.inferences().length;
  const delivery = f.feed(text, language, interim);
  // Master may still submit inference without a loaded model. Simulate the
  // worker's empty reply so this fixture detects that path without hanging.
  if (f.inferences().length !== before) f.reply("");
  await delivery;
}

test("a fresh final retries a failed overlay pair once after its cooldown", async () => {
  const f = fixture();
  f.fail();
  f.setClock(29999);
  await feedWithoutModel(f, "before cooldown");
  assert.deepEqual(f.loads(), ["en:fr"]);
  assert.equal(f.inferences().length, 0);
  f.setClock(31000);
  assert.deepEqual(f.loads(), ["en:fr"]);
  await feedWithoutModel(f, "interim", "en", true);
  assert.deepEqual(f.loads(), ["en:fr"]);
  await feedWithoutModel(f, "retry starts");
  await feedWithoutModel(f, "retry still loading");
  assert.deepEqual(f.loads(), ["en:fr", "en:fr"]);
  assert.deepEqual(f.captions, ["before cooldown", "interim", "retry starts", "retry still loading"]);
  assert.equal(f.inferences().length, 0);
  f.ready();
  const fresh = f.feed("after retry");
  f.reply("translated");
  await fresh;
  assert.equal(f.captions.at(-1), "translated");
});

test("a failed retry does not loop, and a different pair can still translate", async () => {
  const f = fixture();
  f.fail();
  f.setClock(31000);
  await feedWithoutModel(f, "retry starts");
  assert.deepEqual(f.loads(), ["en:fr", "en:fr"]);
  f.fail();
  for (let time = 61000; time < 151000; time += 1000) {
    f.setClock(time);
    await feedWithoutModel(f, "still visible");
  }
  assert.deepEqual(f.loads(), ["en:fr", "en:fr"]);
  assert.equal(f.inferences().length, 0);
  assert.equal(f.captions.at(-1), "still visible");
  await feedWithoutModel(f, "new source begins", "de");
  assert.deepEqual(f.loads(), ["en:fr", "en:fr", "de:fr"]);
  f.ready();
  const fresh = f.feed("new source ready", "de");
  f.reply("translated new pair");
  await fresh;
  assert.equal(f.captions.at(-1), "translated new pair");
});

test("an older load failure cannot mark the new overlay pair failed", async () => {
  const f = fixture();
  const first = f.feed("German starts", "de");
  assert.deepEqual(f.loads(), ["en:fr", "de:fr"]);
  f.fail();
  f.ready();
  f.reply("first German translation");
  await first;
  const latest = f.feed("German continues", "de");
  f.reply("next German translation");
  await latest;
  assert.deepEqual(f.captions, ["first German translation", "next German translation"]);
  assert.deepEqual(f.loads(), ["en:fr", "de:fr"]);
});

test("healthy local translation still sends fresh captions without a retry", async () => {
  const f = fixture();
  f.ready();
  const fresh = f.feed("healthy source");
  f.reply("healthy translation");
  await fresh;
  assert.deepEqual(f.captions, ["healthy translation"]);
  assert.deepEqual(f.loads(), ["en:fr"]);
});
