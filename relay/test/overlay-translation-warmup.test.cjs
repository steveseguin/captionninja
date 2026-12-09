const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '../..', process.env.CAPTION_TEST_PAGE || 'overlay.html'), 'utf8');
const start = page.indexOf('\n\tif (langTo){');
const end = page.indexOf('\n\t////////', start);
assert.ok(start >= 0 && end > start, 'local translation setup missing');
const setup = page.slice(start, end);

function fixture(dual = false) {
    const sent = [], rendered = [], forwarded = [], statuses = [];
    class Worker {
        postMessage(message) { sent.push(structuredClone(message)); }
    }
    const ctx = {
        window: { Worker }, Worker, langTo: 'fr', translationProvider: 'local',
        autoDetectLang: false, forceLocal: true, urlParams: new URLSearchParams(), dualOverlay: dual,
        processReply: (meta, interim) => rendered.push({ ...meta, interim }),
        forwardCaption: (...args) => forwarded.push(args),
        preserveOriginal: (meta, text, interim) => { meta[interim ? 'originalInterm' : 'originalFinal'] = text; },
        status: text => statuses.push(text), console: { log() {}, warn() {} }, overlayClearGeneration: 0,
    };
    vm.createContext(ctx);
    vm.runInContext('var worker, modelRegistry, version; let supportedFromCodes={}, supportedToCodes={};' + setup + '\nthis.fixtureWorker=worker;', ctx);
    const worker = ctx.fixtureWorker;
    return {
        sent, rendered, forwarded, statuses, ctx,
        reply: (...data) => worker.onmessage({ data }),
        caption: (value, interim = false) => ctx.translateCall(value, { [interim ? 'interm' : 'final']: value }, interim),
    };
}

test('original interim and final captions remain visible before registry and model readiness', async () => {
    const h = fixture(true);
    await h.caption('Interim phrase', true);
    assert.deepEqual(h.rendered.map(x => [x.interm, x.originalInterm, x.interim]), [['Interim phrase', 'Interim phrase', true]]);
    assert.deepEqual(h.sent, [['import']]);
    h.reply('import_reply', {}, 'test');
    await h.caption('Final phrase');
    assert.deepEqual(h.rendered.map(x => x.final), [undefined, 'Final phrase']);
    assert.deepEqual(h.sent, [['import'], ['load_model','en','fr']]);
    assert.deepEqual(h.forwarded, []);
});

test('ready model handles fresh captions only, retaining normal output and forwarding', async () => {
    const h = fixture(true);
    await h.caption('Before readiness');
    h.reply('import_reply', {}, 'test');
    h.reply('load_model_reply', 'Model successfully loaded. This model is experimental');
    await h.caption('Fresh phrase');
    const translations = h.sent.filter(x => x[0] === 'translate');
    assert.deepEqual(translations.map(x => x[3]), [['Fresh phrase']]);
    h.reply('translate_reply', ['Nouvelle phrase'], translations[0][4], false);
    assert.deepEqual(h.rendered.map(x => [x.final, x.originalFinal]),
        [['Before readiness', 'Before readiness'], ['Nouvelle phrase', 'Fresh phrase']]);
    assert.deepEqual(h.forwarded, [['Nouvelle phrase', 'Fresh phrase']]);
});

test('failed model load continues to show originals and does not forward them', async () => {
    const h = fixture();
    h.reply('import_reply', {}, 'test');
    h.reply('load_model_reply', 'Model loading failed');
    await h.caption('One phrase');
    await h.caption('Next phrase');
    assert.deepEqual(h.rendered.map(x => x.final), ['One phrase','Next phrase']);
    assert.deepEqual(h.sent, [['import'], ['load_model','en','fr']]);
    assert.deepEqual(h.forwarded, []);
});

test('an older model reply cannot release captions for a new source language', async () => {
    const h = fixture();
    h.reply('import_reply', {}, 'test');
    h.ctx.langFrom = 'es';
    h.ctx.loadModel();
    h.ctx.langFrom = 'de';
    h.ctx.loadModel();
    await h.caption('German during first load');
    h.reply('load_model_reply', 'Model successfully loaded');
    assert.deepEqual(h.sent, [['import'], ['load_model','en','fr'], ['load_model','de','fr']]);
    await h.caption('German during second load');
    assert.deepEqual(h.rendered.map(x => x.final), ['German during first load','German during second load']);
    h.reply('load_model_reply', 'Model successfully loaded');
    await h.caption('German after both loads');
    assert.deepEqual(h.sent.at(-1).slice(0,4), ['translate','de','fr',['German after both loads']]);
});

test('an in-flight translation cannot replace a newer visible original', async () => {
    const h = fixture();
    h.reply('import_reply', {}, 'test');
    h.reply('load_model_reply', 'Model successfully loaded');
    await h.caption('Old English');
    const old = h.sent.at(-1);
    h.ctx.langFrom = 'de';
    h.ctx.loadModel();
    await h.caption('New German');
    h.reply('translate_reply', ['Ancien'], old[4], false);
    assert.deepEqual(h.rendered.map(x => x.final), ['New German']);
    assert.deepEqual(h.forwarded, []);

    h.reply('load_model_reply', 'Model successfully loaded');
    await h.caption('Fresh German');
    h.reply('translate_reply', ['Nouveau'], h.sent.at(-1)[4], false);
    assert.deepEqual(h.rendered.map(x => x.final), ['New German', 'Nouveau']);
    assert.deepEqual(h.forwarded, [['Nouveau', 'Fresh German']]);
});

for (const dual of [false, true]) {
    for (const interim of [false, true]) {
        test(`late failed ${interim ? 'interim' : 'final'} cannot redraw a newer original (dual=${dual})`, async () => {
            const h = fixture(dual);
            h.reply('import_reply', {}, 'test');
            h.reply('load_model_reply', 'Model successfully loaded');
            await h.caption('Old English', interim);
            const old = h.sent.at(-1);
            assert.equal(old[0], 'translate');

            h.ctx.langFrom = 'de';
            h.ctx.loadModel();
            await h.caption('New German', interim);
            const statuses = [...h.statuses];
            // The worker returns an empty string and original metadata on failure.
            // #38 adds an original-text fallback for that reply. It must also be generation-gated.
            h.reply('translate_reply', '', old[4], interim);

            const key = interim ? 'interm' : 'final';
            assert.deepEqual(h.rendered.map(x => x[key]), ['New German']);
            if (dual) {
                assert.equal(h.rendered[0][interim ? 'originalInterm' : 'originalFinal'], 'New German');
            }
            assert.deepEqual(h.statuses, statuses);
            assert.deepEqual(h.forwarded, []);
        });
    }
}
