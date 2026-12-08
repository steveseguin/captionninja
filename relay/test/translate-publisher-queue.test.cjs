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

function fixture() {
	const posted = [], sent = [], statuses = [], timers = [];
	const langFrom = {value: "en"}, langTo = {value: "fr"};
	const worker = {postMessage: data => posted.push(data)};
	const nodes = {output: {innerText: ""}, input: {value: ""}, fullContext: {checked: true}};
	const ctx = vm.createContext({
		window: {}, worker, langFrom, langTo, console: {log() {}}, useSpeechModeV2: false,
		urlParams: new URLSearchParams("label=Desk"), currentTranslationId: 0,
		status: msg => statuses.push(msg), wsPublisher: {publish: msg => sent.push({...msg})},
		document: {getElementById: key => nodes[key]},
		setTimeout: fn => timers.push(fn), clearTimeout() {}
	});
	vm.runInContext(pageHandlers, ctx);
	const reply = data => worker.onmessage({data});
	const load = (to = "fr") => {langTo.value = to; vm.runInContext("loadModel()", ctx);};
	const ack = (msg = "Model successfully loaded") => reply(["load_model_reply", msg]);
	const caption = (text, interim = false) => vm.runInContext(
		"translateCall(" + JSON.stringify(text) + ", " + interim + ")", ctx);
	const tick = () => {
		let spins = 0;
		while (timers.length) {
			assert.ok(++spins < 50, "queue timers should settle");
			timers.shift()();
		}
	};
	const translateRequests = () => posted.filter(item => item[0] === "translate");
	const complete = (i, text) => {
		const req = translateRequests()[i];
		assert.ok(req, "translation must have been dispatched");
		reply(["translate_reply", text, req[4], req[5]]);
	};
	return {load, ack, caption, tick, complete, translateRequests, statuses, sent};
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
