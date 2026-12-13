const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const page = fs.readFileSync(path.join(__dirname, "../../translate.html"), "utf8");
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
	const nodes = {translationQueueNotice: notice, retryTranslation: retry, output: {innerText: ""}, input: {value: ""}, fullContext: {checked: true}};
	const ctx = vm.createContext({
		window: {Worker}, Worker, worker: null, modelRegistry: null, version: null,
		langFrom, langTo, console: {log() {}, warn() {}}, useSpeechModeV2: false,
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
	return {notice, retry, reply, load, ack, caption, tick, complete, imported, workers, translateRequests, statuses, sent, posted};
}

test("an explicit replacement startup failure can be retried without losing queued finals", () => {
	const f = fixture();
	f.load(); f.ack(); f.caption("stalled"); f.caption("first");
	f.tick(30000);
	assert.equal(f.workers.length, 2);
	const old = f.workers[1].onmessage;
	f.reply(["import_error"]);
	assert.equal(f.retry.hidden, false);
	assert.match(f.statuses.at(-1), /Retry translation/);
	f.caption("second");
	f.tick(600000);
	assert.equal(f.workers.length, 2);
	f.retry.click(); f.retry.click();
	assert.equal(f.workers.length, 3);
	assert.equal(f.retry.hidden, true);
	old({data: ["import_error"]});
	f.imported(); f.ack();
	f.complete(1, ["un"]); f.tick();
	f.complete(2, ["deux"]); f.tick();
	assert.deepEqual(f.sent.map(e => e.final), ["un", "deux"]);
});

test("silent import gets its own deadline, without restarting repeatedly", () => {
	const f = fixture({early: true});
	f.tick(299999);
	assert.equal(f.workers[0].terminated, undefined);
	f.tick(1);
	assert.equal(f.workers[0].terminated, true);
	assert.equal(f.retry.hidden, false);
	assert.match(f.statuses.at(-1), /startup timed out/);
	f.tick(600000);
	assert.equal(f.workers.length, 1);
});

test("a delayed successful import does not impose the startup deadline on model download", () => {
	const f = fixture({early: true});
	f.tick(299999);
	f.imported();
	for (let i = 0; i < 5; i++) {
		f.tick(120000);
		f.reply(["load_model_progress"]);
	}
	assert.equal(f.workers[0].terminated, undefined);
	assert.equal(f.retry.hidden, true);
	f.caption("first"); f.ack(); f.complete(0, ["un"]); f.tick();
	assert.equal(f.sent[0].final, "un");
});

test("only the current model failure is actionable and a new language survives manual retry", () => {
	const f = fixture();
	f.load("fr"); f.load("es");
	f.ack("Model loading failed");
	assert.equal(f.retry.hidden, true);
	f.ack("Model loading failed");
	assert.equal(f.retry.hidden, false);
	f.load("de"); f.caption("current");
	f.retry.click(); f.imported(); f.ack();
	assert.deepEqual(Array.from(f.translateRequests()[0].slice(1, 3)), ["en", "de"]);
	f.complete(0, ["aktuell"]); f.tick();
	assert.deepEqual(f.sent.map(e => [e.final, e.ln]), [["aktuell", "de"]]);
});

test("the worker reports explicit initialization errors to the publisher", async () => {
	const source = fs.readFileSync(path.join(__dirname, "../../worker.js"), "utf8");
	const posted = [];
	const sandbox = vm.createContext({
		self: {location: {href: "https://example.test/worker.js"}}, URL,
		console: {debug() {}, error() {}}, postMessage: payload => posted.push(Array.from(payload)),
		importScripts() { throw new Error("offline runtime"); },
	});
	vm.runInContext(source, sandbox);
	vm.runInContext('onmessage({data: ["import"]})', sandbox);
	await vm.runInContext("translationTasks", sandbox);
	assert.deepEqual(posted, [["import_error"]]);
});

test("a stopped worker keeps older finals, bounds new ones, and shows the drop count", () => {
	const f = fixture();
	f.load(); f.ack(); f.caption("stalled");
	f.tick(30000);
	f.reply(["import_error"]);
	for (let i = 0; i < 131; i++) f.caption("caption " + i);
	assert.equal(f.notice.hidden, false);
	assert.match(f.notice.innerText, /3 new captions/);
	f.retry.click(); f.imported(); f.ack();
	for (let i = 0; i < 128; i++) {
		assert.equal(f.translateRequests()[i + 1][3][0], "caption " + i);
		f.complete(i + 1, ["résultat " + i]); f.tick();
	}
	assert.equal(f.translateRequests().length, 129);
	assert.equal(f.sent.length, 128);
	assert.equal(f.notice.hidden, false);
	f.load("es");
	assert.equal(f.notice.hidden, true);
});

test("a large caption cannot bypass the character budget, and new work can resume", () => {
	const f = fixture();
	f.load();
	f.caption("a".repeat(100000)); f.caption("b".repeat(40000));
	assert.match(f.notice.innerText, /1 new caption\./);
	f.ack(); f.complete(0, ["un"]); f.tick();
	f.caption("after space frees");
	assert.equal(f.translateRequests()[1][3][0], "after space frees");
	f.complete(1, ["deux"]); f.tick();
	assert.deepEqual(f.sent.map(e => e.final), ["un", "deux"]);
});

test("silent model load can be retried once without discarding queued finals", () => {
	const f = fixture();
	f.load(); f.caption("first");
	f.tick(299999);
	assert.equal(f.retry.hidden, true);
	f.tick(1);
	assert.equal(f.workers[0].terminated, true);
	assert.equal(f.retry.hidden, false);
	assert.match(f.statuses.at(-1), /stopped making progress/);
	f.tick(600000);
	assert.equal(f.workers.length, 1);
	f.retry.click(); f.imported(); f.ack(); f.complete(0, ["un"]); f.tick();
	assert.deepEqual(f.sent.map(e => e.final), ["un"]);
});

test("worker reports verified cached and downloaded model assets as progress", async () => {
	const src = fs.readFileSync(path.join(__dirname, "../../worker.js"), "utf8");
	const posted = [];
	let fetches = 0, cached = true;
	const bytes = new Uint8Array([1]).buffer;
	const sandbox = vm.createContext({
		self: {location: {href: "https://example.test/worker.js"}}, URL, AbortController, Response,
		console: {debug() {}, error() {}, warn() {}},
		postMessage: value => posted.push(Array.from(value)),
		caches: {async open() { return {
			async match() { return cached ? {async arrayBuffer() { return bytes; }} : null; },
			async put() {},
		}; }},
		crypto: {subtle: {async digest() { return new Uint8Array(32).buffer; }}},
		async fetch() { fetches++; return {ok: true, async arrayBuffer() { return bytes; }}; },
		setTimeout, clearTimeout,
	});
	vm.runInContext(src, sandbox);
	for (const isCached of [true, false]) {
		cached = isCached;
		await vm.runInContext('downloadAsArrayBuffer("/models/asset", {size: 1, expectedSha256Hash: "00".repeat(32)})', sandbox);
	}
	assert.equal(fetches, 1);
	assert.deepEqual(posted, [["load_model_progress"], ["load_model_progress"]]);
});
