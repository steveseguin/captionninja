const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../translation-providers.js'), 'utf8');
const official = 'https://api.openai.com/v1';
const luna = 'gpt-6-luna';

function fixture(statuses = [200]) {
  const calls = [];
  const window = {};
  vm.runInNewContext(source, {
    window,
    fetch: async (url, request) => {
      const status = statuses[calls.length];
      calls.push({ url, body: JSON.parse(request.body) });
      assert.ok(status, 'unexpected extra fetch');
      return {
        ok: status === 200,
        status,
        json: async () => status !== 200
          ? { error: { message: 'synthetic API error' } }
          : url.endsWith('/responses')
            ? { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Bonjour.' }] }] }
            : { choices: [{ message: { content: 'Bonjour.' } }] }
      };
    }
  });
  const provider = window.CaptionTranslationProviders;
  return {
    calls,
    translate: input => provider.translateText(
      provider.resolveConfig(new URLSearchParams(input)), 'Hello.', 'en', 'fr'
    )
  };
}

test('explicit hosted Luna uses the Chat Completions reasoning field', async () => {
  const f = fixture();
  const result = await f.translate({ tprovider: 'openai', tmodel: luna });
  assert.equal(result.translatedText, 'Bonjour.');
  const [{ url, body }] = f.calls;
  assert.equal(url, official + '/chat/completions');
  assert.equal(body.model, luna);
  assert.equal(body.reasoning_effort, 'none');
  assert.ok(!('temperature' in body) && !('reasoning' in body));
});

test('hosted Luna keeps 404 fallback and uses the Responses reasoning field', async () => {
  const f = fixture([404, 200]);
  const result = await f.translate({ turl: official + '/responses', tmodel: luna });
  assert.equal(result.translatedText, 'Bonjour.');
  assert.deepEqual(f.calls.map(call => call.url), [official + '/chat/completions', official + '/responses']);
  const body = f.calls[1].body;
  assert.deepEqual(body.reasoning, { effort: 'none' });
  assert.ok(!('temperature' in body) && !('reasoning_effort' in body));
});

test('hosted Luna does not retry an HTTP 400', async () => {
  const f = fixture([400]);
  await assert.rejects(f.translate({ tprovider: 'openai', tmodel: luna }), { status: 400 });
  assert.equal(f.calls.length, 1);
});

for (const [label, params, expectedModel, statuses] of [
  ['inherited hosted default', { tprovider: 'openai' }, 'gpt-4o-mini', [200]],
  ['explicit dated hosted model', { tprovider: 'openai', tmodel: 'gpt-4o-mini-2024-07-18' }, 'gpt-4o-mini-2024-07-18', [200]],
  ['custom endpoint with the same model name', { turl: 'https://proxy.example.invalid/v1', tmodel: luna }, luna, [404, 200]],
  ['lookalike hostname', { turl: 'https://api.openai.com.example.invalid/v1', tmodel: luna }, luna, [200]],
  ['Ollama default', { tprovider: 'ollama' }, 'llama3.1', [200]],
]) {
  test(label + ' keeps its request shape', async () => {
    const f = fixture(statuses);
    await f.translate(params);
    for (const { body } of f.calls) {
      assert.equal(body.model, expectedModel);
      assert.equal(body.temperature, 0);
      assert.ok(!('reasoning' in body) && !('reasoning_effort' in body));
    }
  });
}
