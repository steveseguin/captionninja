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
	const nodes = {output: {innerText: ""}, input: {value: ""}, fullContext: {checked: true}};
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
	return {load, ack, caption, tick, complete, imported, workers, translateRequests, statuses, sent, posted};
}

test("rapid language changes do not admit captions before the current model", () => {
	const f = fixture();
	f.load("fr"); f.load("es");
	f.caption("first"); f.caption("second");
	f.ack();
	assert.equal(f.translateRequests().length, 0);
	f.ack();
	assert.equal(f.translateRequests().length, 1);
	f.complete(0, ["primero"]); f.tick();
	f.complete(1, ["segundo"]); f.tick();
	assert.deepEqual(f.sent, [
		{msg: true, final: "primero", id: 1, c: true, ln: "es", label: "Desk"},
		{msg: true, final: "segundo", id: 2, c: true, ln: "es", label: "Desk"}
	]);
});

for (const [name, empty, interim] of [["empty final", "", false], ["blank final", ["  "], false],
	["empty interim", [], true]]) {
	test(name + " retires without blocking or publishing", () => {
		const f = fixture();
		f.load(); f.ack();
		f.caption("unavailable", interim); f.caption("later");
		f.complete(0, empty); f.tick();
		assert.equal(f.sent.length, 0);
		f.complete(1, ["plus tard"]); f.tick();
		assert.equal(f.sent[0].id, 2);
		assert.equal(f.sent[0].final, "plus tard");
	});
}

test("old replies cannot retire the current generation's item", () => {
	const f = fixture();
	f.load(); f.ack(); f.caption("old");
	f.load("es"); f.caption("new"); f.ack(); f.caption("next");
	f.complete(0, ["ancien"]); f.tick();
	assert.equal(f.sent.length, 0);
	assert.equal(f.translateRequests().length, 2);
	f.complete(1, ["nuevo"]); f.tick();
	f.complete(2, ["siguiente"]); f.tick();
	assert.deepEqual(f.sent.map(e => [e.id, e.final, e.ln]), [[2, "nuevo", "es"], [3, "siguiente", "es"]]);
});

test("selecting the same pair again still waits for the latest load", () => {
	const f = fixture();
	f.load(); f.load(); f.caption("hello");
	f.ack("Model loading failed");
	assert.equal(f.translateRequests().length, 0);
	assert.ok(!f.statuses.includes("Model loading failed"));
	f.ack();
	f.complete(0, ["bonjour"]); f.tick();
	assert.equal(f.sent.length, 1);
});

test("duplicate translate acknowledgments cannot clear a newer pending item", () => {
	const f = fixture();
	f.load(); f.ack(); f.caption("first"); f.caption("second");
	f.complete(0, ["un"]); f.tick();
	f.complete(0, ["un en double"]); f.tick();
	f.complete(1, ["deux"]); f.tick();
	assert.deepEqual(f.sent.map(e => [e.id, e.final]), [[1, "un"], [2, "deux"]]);
});

test("final captions retain order and retire an older queued interim", () => {
	const f = fixture();
	f.load(); f.ack();
	f.caption("first"); f.caption("older interim", true); f.caption("second");
	f.complete(0, ["un"]); f.tick();
	f.complete(1, ["deux"]); f.tick();
	assert.deepEqual(f.sent.map(e => [e.id, e.final]), [[1, "un"], [3, "deux"]]);
	assert.equal(f.translateRequests().length, 2);
});

test("timed-out caption retires, replacement reloads the pair, and waiting finals survive", () => {
	const f = fixture();
	f.load(); f.ack();
	f.caption("stalled"); f.caption("obsolete preview", true); f.caption("first");
	const stale = f.workers[0].onmessage, old = f.translateRequests()[0];
	f.tick(29999);
	assert.equal(f.workers.length, 1);
	f.tick(1);
	assert.equal(f.workers.length, 2);
	assert.ok(f.workers[0].terminated);
	f.caption("second");
	stale({data: ["translate_reply", ["obsolete worker"], old[4], old[5]]});
	f.imported(); f.ack();
	assert.deepEqual(Array.from(f.translateRequests()[1].slice(1, 3)), ["en", "fr"]);
	f.complete(1, ["un"]); f.tick();
	f.complete(2, ["deux"]); f.tick(30000);
	assert.deepEqual(f.sent.map(e => [e.id, e.final, e.ln]), [[3, "un", "fr"], [4, "deux", "fr"]]);
	assert.equal(f.workers.length, 2);
});

test("language choice during recovery waits for the replacement's latest model", () => {
	const f = fixture();
	f.load(); f.ack(); f.caption("stalled"); f.caption("old language");
	f.tick(30000);
	f.load("es"); f.caption("new language");
	f.imported(); f.ack();
	assert.deepEqual(Array.from(f.translateRequests()[1].slice(1, 3)), ["en", "es"]);
	f.complete(1, ["nuevo"]); f.tick(30000);
	assert.deepEqual(f.sent.map(e => [e.id, e.final, e.ln]), [[3, "nuevo", "es"]]);
});

test("a stale reply cannot cancel the new caption's watchdog", () => {
	const f = fixture();
	f.load(); f.ack(); f.caption("old");
	f.load("es"); f.ack(); f.caption("stalled"); f.caption("later");
	f.complete(0, ["wrong"]);
	f.tick(30000);
	assert.equal(f.workers.length, 2);
	f.imported(); f.ack(); f.complete(2, ["después"]); f.tick();
	assert.deepEqual(f.sent.map(e => [e.id, e.final, e.ln]), [[3, "después", "es"]]);
});

test("switching language does not lose the watchdog for a blocked earlier translation", () => {
	const f = fixture();
	f.load(); f.ack(); f.caption("stalled");
	f.load("es"); f.caption("new language");
	f.tick(30000);
	assert.equal(f.workers.length, 2);
	f.imported(); f.ack();
	assert.deepEqual(Array.from(f.translateRequests()[1].slice(1, 3)), ["en", "es"]);
	f.complete(1, ["nuevo"]); f.tick();
	assert.deepEqual(f.sent.map(e => [e.id, e.final, e.ln]), [[2, "nuevo", "es"]]);
});

test("finals before the registry call use the first populated language pair", () => {
	const f = fixture({early: true});
	f.caption("early final");
	assert.equal(f.translateRequests().length, 0);
	f.imported(); f.ack();
	assert.deepEqual(Array.from(f.translateRequests()[0].slice(1, 3)), ["en", "fr"]);
	f.complete(0, ["bonjour"]); f.tick();
	assert.deepEqual(f.sent.map(e => [e.id, e.final, e.ln]), [[1, "bonjour", "fr"]]);
});
