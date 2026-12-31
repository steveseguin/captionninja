/* MPL-2.0 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const root = join(__dirname, '../..');
const providerSource = readFileSync(join(root, 'translation-providers.js'), 'utf8');
const pageSource = readFileSync(join(root, 'translate_premium.html'), 'utf8');
const appStart = pageSource.indexOf('const app = {');
const appEnd = pageSource.indexOf("document.addEventListener('DOMContentLoaded'", appStart);
assert.ok(appStart >= 0 && appEnd > appStart, 'expected premium publisher script');
const appSource = pageSource.slice(appStart, appEnd);

function openPublisher(params = {}) {
  const elements = new Map(), saved = new Map(), calls = [], published = [];
  const location = new URL('https://caption.example/translate_premium.html');
  location.searchParams.set('room', 'fixture-room');
  for (const [key, value] of Object.entries({ tprovider: 'openai', ...params })) {
    location.searchParams.set(key, value);
  }
  const window = { location };
  const context = {
    window, URLSearchParams, AbortController,
    navigator: { language: 'en-US' },
    document: { getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, { value: '', checked: id === 'enabledTranscription', classList: { toggle() {} } });
      }
      return elements.get(id);
    } },
    localStorage: {
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: key => saved.delete(key),
    },
    setTimeout: (fn, ms) => ms === 3000 ? 1 : setTimeout(fn, ms),
    clearTimeout: id => { if (id !== 1) clearTimeout(id); },
    console,
    fetch: async (url, request) => {
      calls.push({ url, body: JSON.parse(request.body) });
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Bonjour' } }] }) };
    },
  };
  runInNewContext(providerSource, context);
  const app = runInNewContext(appSource + '\napp;', context);
  app.initTranslationProvider();
  app.state.myLangCode = 'en';
  app.state.targetLang = 'fr';
  app.state.roomId = 'fixture-room';
  app.wsPublisher = { publish: data => published.push(data) };
  app.updateShareLink();
  return { app, window, elements, calls, published };
}

async function translate(h, expectedModel, expectedEndpoint = 'https://api.openai.com/v1/chat/completions') {
  await h.app.translateText('Hello');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, expectedEndpoint);
  assert.equal(h.calls[0].body.model, expectedModel);
  assert.equal(h.elements.get('output').innerHTML, '<span>Bonjour</span>');
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].final, 'Bonjour');
  assert.equal(h.published[0].ln, 'fr');
}

const retired = 'gpt-4o-mini-2024-07-18';
const defaultModel = 'gpt-4o-mini';

test('clearing the hosted Model field uses its inherited default and leaves the OBS link unchanged', async () => {
  const h = openPublisher({ tmodel: retired });
  const originalQuery = h.window.location.search;
  const field = h.elements.get('providerModel');
  assert.equal(field.value, retired);
  field.value = '';
  await translate(h, defaultModel);
  assert.equal(h.window.location.search, originalQuery);
  assert.equal(h.elements.get('shareLink').href, 'https://caption.example/overlay?room=fixture-room');
});

test('whitespace clears both saved model aliases on a resolved hosted Responses endpoint', async () => {
  const h = openPublisher({
    turl: 'https://api.openai.com/v1/responses/',
    tmodel: retired,
    translatemodel: 'explicit-backup',
  });
  h.elements.get('providerModel').value = '  ';
  await translate(h, defaultModel);
});

test('clearing a legacy model alias works with the hosted root URL', async () => {
  const h = openPublisher({ turl: 'https://api.openai.com/', translatemodel: retired });
  assert.equal(h.elements.get('providerModel').value, retired);
  h.elements.get('providerModel').value = '';
  await translate(h, defaultModel);
});

test('a fresh publisher still inherits its current default without model aliases', async () => {
  await translate(openPublisher(), defaultModel);
});

test('opening the saved publisher link still seeds and uses the explicit model', async () => {
  const h = openPublisher({ tmodel: retired });
  assert.equal(h.elements.get('providerModel').value, retired);
  await translate(h, retired);
});

test('a nonblank UI edit still overrides the seeded model', async () => {
  const h = openPublisher({ tmodel: retired });
  h.elements.get('providerModel').value = 'new-explicit-model';
  await translate(h, 'new-explicit-model');
});

for (const base of ['https://proxy.example/v1','https://api.openai.com.example/v1','https://api.openai.com:8443/v1']) {
  test('custom endpoint keeps its saved model when cleared: ' + base, async () => {
    const h = openPublisher({ turl: base, tmodel: 'proxy-model' });
    h.elements.get('providerModel').value = '';
    await translate(h, 'proxy-model', base + '/chat/completions');
  });
}

test('Ollama retains the saved model when its field is cleared', async () => {
  const h = openPublisher({ tprovider: 'ollama', tmodel: 'custom-ollama' });
  h.elements.get('providerModel').value = '';
  await translate(h, 'custom-ollama', 'http://127.0.0.1:11434/v1/chat/completions');
});
