const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.CAPTION_OVERLAY_SOURCE || path.join(__dirname, '../../overlay.html'), 'utf8');
const start = source.indexOf('class TextToSpeech {');
const end = source.indexOf('const tts = new TextToSpeech()', start);
assert.ok(start >= 0 && end > start);
const classSource = source.slice(start, end);

function fixture(param, explicit = 'en-GB') {
    const requests = [], playback = [], native = [];
    const audio = { src: '', play() { playback.push(this.src); return Promise.resolve(); } };
    const context = vm.createContext({
        window: { location: { search: '?speech&' + param }, speechSynthesis: {
            getVoices: () => [], speak: utterance => native.push(utterance)
        }},
        document: { createElement: tag => {
            assert.equal(tag, 'audio');
            return audio;
        }, getElementById: () => null },
        navigator: { userAgent: 'test' },
        ttsLang: explicit, langTo: false, currentLanguage: 'en-GB',
        getLocaleFromLang: v => v,
        URLSearchParams,
        URL: { createObjectURL: () => 'blob:fixture' },
        SpeechSynthesisUtterance: class {},
        console: { error() {}, warn() {} },
        fetch(url, options) {
            let resolve, reject;
            const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
            requests.push({ url, body: JSON.parse(options.body), resolve, reject });
            return promise;
        },
    });
    vm.runInContext(classSource + '\nthis.instance = new TextToSpeech();', context);
    return { context, tts: context.instance, requests, playback, audio, native };
}

const drain = () => new Promise(resolve => setImmediate(resolve));
async function finish(f, index) {
    f.requests[index].resolve({
        json: async () => ({ audioContent: 'mock', audio_data: 'mock' }),
        blob: async () => ({ mock: true })
    });
    await drain();
    f.audio.onended();
    await drain();
}

for (const [label, param, read] of [
    ['Google', 'googlettskey=fixture', b => b.input.text],
    ['ElevenLabs', 'elevenlabskey=fixture', b => b.text],
    ['Speechify', 'speechifykey=fixture', b => b.input],
]) {
    test(label + ' drains queued caption strings in arrival order', async () => {
        const f = fixture(param);
        ['first caption', 'second caption', 'third caption'].forEach(text => f.tts.speak(text));
        assert.equal(f.requests.length, 1);
        await finish(f, 0);
        assert.equal(f.requests.length, 2);
        await finish(f, 1);
        assert.equal(f.requests.length, 3);
        await finish(f, 2);
        const expected = ['first caption', 'second caption', 'third caption'];
        assert.deepEqual(f.requests.map(r => read(r.body)), label === 'Speechify' ? expected.map(v => '<speak>' + v + '</speak>') : expected);
        assert.equal(f.playback.length, 3);
        assert.equal(f.tts.premiumQueueTTS.length, 0);
        assert.equal(f.tts.premiumQueueActive, false);
    });
}

test('Google uses caption language when no URL language is set, preserving language at enqueue', async () => {
    const f = fixture('googlettskey=fixture', null);
    f.context.currentLanguage = 'en-GB';
    f.tts.speak('one');
    f.context.currentLanguage = 'fr-FR';
    f.tts.speak('deux');
    f.context.currentLanguage = 'de-DE';
    f.tts.speak('drei');
    f.context.currentLanguage = 'it-IT';
    await finish(f, 0);
    await finish(f, 1);
    await finish(f, 2);
    assert.deepEqual(f.requests.map(r => r.body.voice.languageCode), ['en-gb', 'fr-fr', 'de-de']);
    assert.deepEqual(f.requests.map(r => r.body.voice.name), ['en-GB-Standard-A', undefined, undefined]);
    assert.deepEqual(f.requests.map(r => r.body.input.text), ['one', 'deux', 'drei']);
});

test('a failed hosted request drains the next caption without corrupting its text', async () => {
    const f = fixture('googlettskey=fixture');
    f.tts.speak('will fail');
    f.tts.speak('next caption');
    f.requests[0].reject(new Error('synthetic provider failure'));
    await drain();
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].body.input.text, 'next caption');
    await finish(f, 1);
    assert.equal(f.tts.premiumQueueActive, false);
});

test('native readout remains immediate with the live caption language', () => {
    const f = fixture('', null);
    f.context.currentLanguage = 'fr-FR';
    f.tts.speak('bonjour');
    assert.equal(f.native.length, 1);
    assert.equal(f.native[0].text, 'bonjour');
    assert.equal(f.native[0].lang, 'fr-FR');
    assert.equal(f.requests.length, 0);
});

test('Google retains a caller-selected voice rather than overriding it on queued captions', async () => {
    const f = fixture('googlettskey=fixture&voicegoogle=fr-FR-Standard-B', 'fr-FR');
    f.tts.speak('bonjour');
    f.tts.speak('au revoir');
    await finish(f, 0);
    await finish(f, 1);
    assert.deepEqual(f.requests.map(r => r.body.voice.name), ['fr-FR-Standard-B', 'fr-FR-Standard-B']);
    assert.deepEqual(f.requests.map(r => r.body.voice.languageCode), ['fr-fr', 'fr-fr']);
});
