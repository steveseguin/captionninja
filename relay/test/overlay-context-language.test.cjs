const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '../..', process.env.CAPTION_TEST_PAGE || 'overlay.html'), 'utf8');
function section(first, after) {
    const start = page.indexOf(first);
    const end = page.indexOf(after, start);
    assert.ok(start >= 0 && end > start, 'overlay code missing: ' + first);
    return page.slice(start, end);
}
const handler = section('function handleSocketMessage(event)', '\n\tvar privateViewer');
const translate = section('var translateCall = async', '\n\t\t\t};') + '\n\t\t\t};';

function fixture(contextSize = 2, useContext = true) {
    const requested = [], rendered = [], forwarded = [];
    const ctx = vm.createContext({
        langFrom: 'en-CA', langTo: 'fr', autoDetectLang: false, useContext, contextSize,
        messageHistory: [], needsTranslation: true, googleApiKey: 'stub', forceLocal: false,
        dualOverlay: false, remoteTranslationEnabled: true, worker: null,
        overlayClearGeneration: 0, loadModel() {},
        translateViaProvider: async (text, source, target) => {
            requested.push([text, source.split('-')[0].toLowerCase(), target]);
            return 'translated: ' + text;
        },
        processReply: meta => rendered.push({ ...meta }),
        forwardCaption: (...args) => forwarded.push(args),
    });
    vm.runInContext(translate + '\nconst actualTranslate = translateCall;\n' + handler +
        '\nvar pending; translateCall = (...args) => { pending = actualTranslate(...args); };', ctx);
    return {
        requested, rendered, forwarded,
        async send(data) {
            ctx.pending = undefined;
            ctx.handleSocketMessage({ data: JSON.stringify(data) });
            await ctx.pending;
        },
        text() { return requested.map(r => r[0]); },
    };
}

for (const [label, count] of [['context', 2], ['fullcontext', 1000]]) {
    test(label + ' starts a fresh context on an explicit source-language switch', async () => {
        const h = fixture(count);
        await h.send({ final: 'one', ln: 'en-CA' });
        await h.send({ final: 'zwei', ln: 'de-DE' });
        await h.send({ final: 'drei' });
        assert.deepEqual(h.requested, [['one', 'en', 'fr'], ['zwei', 'de', 'fr'], ['zwei drei', 'de', 'fr']]);
        assert.deepEqual(h.forwarded, [
            ['translated: one', 'one'],
            ['translated: zwei', 'zwei'],
            ['translated: zwei drei', 'drei'],
        ]);
    });
}

test('a new-language interim clears old finals but is not added or posted', async () => {
    const h = fixture();
    await h.send({ final: 'one', ln: 'en' });
    await h.send({ interm: 'zw', ln: 'de' });
    await h.send({ final: 'zwei' });
    assert.deepEqual(h.text(), ['one', 'zw', 'zwei']);
    assert.deepEqual(h.forwarded.map(([, original]) => original), ['one', 'zwei']);
});

test('returning to an earlier language starts again rather than reviving old context', async () => {
    const h = fixture();
    await h.send({ final: 'one', ln: 'en' });
    await h.send({ final: 'zwei', ln: 'de' });
    await h.send({ final: 'three', ln: 'en' });
    assert.deepEqual(h.text(), ['one', 'zwei', 'three']);
});

test('same-target originals still display without triggering a chat post', async () => {
    const h = fixture();
    await h.send({ final: 'one', ln: 'en' });
    await h.send({ final: 'deux', ln: 'fr' });
    await h.send({ final: 'drei', ln: 'de' });
    assert.deepEqual(h.text(), ['one', 'drei']);
    assert.equal(h.rendered[1].final, 'deux');
    assert.deepEqual(h.forwarded.map(([, original]) => original), ['one', 'drei']);
});

test('region changes and untagged finals keep same-language history', async () => {
    const h = fixture();
    await h.send({ final: 'one', ln: 'en-CA' });
    await h.send({ final: 'two', ln: 'EN-GB' });
    await h.send({ final: 'three' });
    assert.deepEqual(h.text(), ['one', 'one two', 'one two three']);
});

test('context off continues to translate one final at a time', async () => {
    const h = fixture(2, false);
    await h.send({ final: 'one', ln: 'en' });
    await h.send({ final: 'two', ln: 'en' });
    await h.send({ final: 'drei', ln: 'de' });
    assert.deepEqual(h.text(), ['one', 'two', 'drei']);
});
