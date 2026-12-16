const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const page = fs.readFileSync(process.env.CAPTION_TRANSLATION_FIXTURE || path.join(__dirname, "../../translate.html"), "utf8");
const from = page.indexOf("let translationQueue =");
const to = page.indexOf("const findFirstSupportedTo", from);
assert.ok(from >= 0 && to > from);
const pageHandlers = page.slice(from, to);

function fixture({early = false} = {}) {
	const posted = [], sent = [], statuses = [], workers = [];
	const timers = new Map();
	let timerID = 0, now = 0;
	const langFrom = {value: early ? "" : "en"}, langTo = {value: early ? "" : "fr"};
	class Worker {
		constructor() { workers.push(this); }
		postMessage(data) { posted.push(data); }
		terminate() { this.terminated = true; }
	}
	const retry = {hidden: true, addEventListener(_event, click) { this.click = click; }};
	const notice = {hidden: true, innerText: ""};
	const nodes = {translationQueueNotice: notice, translationQueueFull: notice, retryTranslation: retry, output: {innerText: ""}, input: {value: ""}, fullContext: {checked: true}};
	const ctx = vm.createContext({
		window: {Worker}, Worker, worker: null, modelRegistry: null, version: null,
		langFrom, langTo, clearPendingFinalTimer() {}, pendingFinalSource: "", console: {log() {}, warn() {}}, useSpeechModeV2: false,
		urlParams: new URLSearchParams("label=Desk"), currentTranslationId: 0,
		init() {
			if (early) {
				langFrom.value = "en";
				langTo.value = "fr";
				vm.runInContext("loadModel()", ctx);
			}
		},
		status: msg => statuses.push(msg), wsPublisher: {publish: msg => sent.push({...msg})},
		document: {getElementById: key => nodes[key]},
		setTimeout(fn, delay = 0) { timers.set(++timerID, {fn, when: now + delay}); return timerID; },
		clearTimeout(id) { timers.delete(id); }
	});
	vm.runInContext(pageHandlers, ctx);
	const reply = data => workers.at(-1).onmessage({data});
	const imported = () => reply(["import_reply", {}, "test"]);
	if (!early) imported();
	const load = (to = "fr") => {langTo.value = to; vm.runInContext("loadModel()", ctx);};
	const ack = (msg = "Model successfully loaded") => reply(["load_model_reply", msg]);
	const caption = (text, interim = false) => vm.runInContext(
		"translateCall(" + JSON.stringify(text) + ", " + interim + ")", ctx);
	const tick = (delta = 0) => {
		const end = now + delta;
		let spins = 0;
		while (true) {
			const next = [...timers].filter(([, t]) => t.when <= end).sort((a, b) => a[1].when - b[1].when)[0];
			if (!next) break;
			assert.ok(++spins < 50, "queue timers should settle");
			const [id, t] = next;
			timers.delete(id);
			now = t.when;
			t.fn();
		}
		now = end;
	};
	const translateRequests = () => posted.filter(item => item[0] === "translate");
	const complete = (i, text) => {
		const req = translateRequests()[i];
		assert.ok(req, "translation must have been dispatched");
		reply(["translate_reply", text, req[4], req[5]]);
	};
	return {queueLength: () => vm.runInContext("translationQueue.length", ctx), notice, retry, reply, load, ack, caption, tick, complete, imported, workers, translateRequests, statuses, sent, posted};
}



test("cold model load keeps the first 100 finals instead of growing the wait queue", () => {
  const f = fixture();
  f.load();
  for (let i = 0; i < 150; i++) f.caption("Caption " + i);
  assert.equal(f.queueLength(), 100);
  assert.equal(f.notice.hidden, false);
  f.ack();
  for (let i = 0; i < 100; i++) {
    assert.equal(f.translateRequests()[i][3][0], "Caption " + i);
    f.complete(i, ["Result " + i]);
    f.tick();
  }
  assert.equal(f.translateRequests().length, 100);
  assert.equal(f.sent.length, 100);
  assert.equal(f.notice.hidden, false);
});

test("the character cap counts the active final and accepts new input after it drains", () => {
  const f = fixture();
  f.load();
  f.ack();
  f.caption("x".repeat(131072));
  f.caption("extra");
  assert.equal(f.queueLength(), 0);
  assert.equal(f.notice.hidden, false);
  f.complete(0, ["First"]);
  f.tick();
  f.caption("fresh");
  f.complete(1, ["Fresh"]);
  f.tick();
  assert.deepEqual(f.sent.map(x => x.final), ["First", "Fresh"]);
});

test("the overload warning survives a restart and clears for a new language", () => {
  const f = fixture();
  f.load();
  f.reply(["load_model_reply", "Failed to load model"]);
  for (let i = 0; i < 105; i++) f.caption("Caption " + i);
  assert.equal(f.queueLength(), 100);
  assert.equal(f.notice.hidden, false);
  f.retry.onclick();
  f.imported();
  f.ack();
  assert.equal(f.notice.hidden, false);
  f.load("es");
  assert.equal(f.notice.hidden, true);
});

test("an overloaded interim preview does not show the final caption warning", () => {
  const f = fixture();
  f.load();
  f.ack();
  f.caption("x".repeat(131072));
  f.caption("extra preview", true);
  assert.equal(f.queueLength(), 0);
  assert.equal(f.notice.hidden, true);
});
