const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const worker = fs.readFileSync(process.env.CAPTION_TEST_WORKER || path.join(__dirname, '../../worker.js'), 'utf8');
const proxy = 'https://googlestorage.vdo.workers.dev/corsproxy/?apiurl=';
const ver = 'fixtures';
const latest = root => `${root}/latest.txt`;
const registry = root => `${root}/${ver}/registry.json`;
const registryPair = root => [[latest(root), ver], [registry(root), { ende: {} }]];

function workerFixture(workerPath, routes) {
    const requests = [], replies = [];
    const ctx = vm.createContext({
        URL, AbortController, setTimeout, clearTimeout,
        self: { location: { href: 'https://example.test' + workerPath + '?ver=35' } },
        console: { debug() {}, warn() {}, error() {} },
        importScripts() {},
        loadBergamotRuntime: async () => ({ module: {}, modern: true }),
        postMessage: msg => replies.push(JSON.parse(JSON.stringify(msg))),
        fetch: async url => {
            requests.push(url);
            const data = routes.get(url);
            return { ok: data !== undefined, status: data === undefined ? 404 : 200,
                text: async () => data, json: async () => data };
        },
    });
    vm.runInContext(worker, ctx, { filename: 'worker.js' });
    return { requests, replies,
        importRuntime: () => vm.runInContext('onmessage({data:["import"]}); translationTasks', ctx),
        assetFallback: url => { ctx.testURL = url; return vm.runInContext('getRemoteFallbackURL(testURL)', ctx); },
    };
}

for (const [workerPath, root] of [
    ['/worker.js', '/models'],
    ['/captionninja/worker.js', '/captionninja/models'],
    ['/projects/My%20Captions/v1/worker.js', '/projects/My%20Captions/v1/models'],
]) {
    test('translation registry stays local for ' + workerPath, async () => {
        const h = workerFixture(workerPath, new Map(registryPair(root)));
        await h.importRuntime();
        assert.deepEqual(h.requests, [latest(root), registry(root)]);
        assert.ok(h.replies.some(([event, data, version]) => event === 'import_reply' && data.ende && version === ver));
        const file = `/${ver}/ende/model.bin`;
        assert.equal(h.assetFallback(root + file), proxy + file);
    });
}

test('subpath with no registry falls back to shared local models', async () => {
    const local = '/captions/models';
    const h = workerFixture('/captions/worker.js', new Map([[latest(local), ver], ...registryPair('/models')]));
    await h.importRuntime();
    assert.deepEqual(h.requests, [latest(local), registry(local), latest('/models'), registry('/models')]);
    assert.ok(h.replies.some(([event]) => event === 'import_reply'));
    assert.equal(h.assetFallback(`/models/${ver}/ende/model.bin`), `${proxy}/${ver}/ende/model.bin`);
});

test('missing local roots fall back once to the remote registry', async () => {
    const h = workerFixture('/captions/worker.js', new Map(registryPair(proxy)));
    await h.importRuntime();
    assert.deepEqual(h.requests, [latest('/captions/models'), latest('/models'), latest(proxy), registry(proxy)]);
    assert.ok(h.replies.some(([event]) => event === 'import_reply'));
    assert.equal(h.assetFallback(`${proxy}/${ver}/ende/model.bin`), null);
});
