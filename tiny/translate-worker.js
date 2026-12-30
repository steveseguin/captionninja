// Same ordered message protocol as the Bergamot worker.
import { runtime, pack } from './runtime.js';
import { translationCodes, baseCode, languageName } from './languages.js';

let engine, core, translator, currentPair;
const finals = new Map(), previews = new Map();
let predictionTimer, prediction;
const model = name => pack('tinytranslate', name + '.ttpack');

async function loadPair(from, to) {
  const source = baseCode(from);
  const target = baseCode(to);
  const pair = source + '/' + target;
  if (currentPair === pair) return;
  if (!translationCodes.includes(source) || !translationCodes.includes(target)) {
    throw new Error('Unsupported TinyTranslate language pair');
  }
  const api = engine.api;
  if (translator) api.tinytranslate_free(translator);
  currentPair = translator = null;
  finals.clear();
  previews.clear();
  if (source !== target) {
    const [shared, ...parts] = await Promise.all([
      core ? null : model('core'), model(source), model(source + '_in'),
      model(target), model(target + '_out')
    ]);
    if (!core) core = await engine.loadModel([shared], api.tinytranslate_core_load);
    translator = await engine.loadModel(parts, (...args) => api.tinytranslate_load(core, ...args));
  }
  currentPair = pair;
}

function remember(cache, text, output) {
  if (text.length > 1024 || !output) return;
  if (cache.size >= 32) cache.delete(cache.keys().next().value);
  cache.set(text, output);
}

// Speculation runs one beam step at a time. A correction or language switch
// can cancel it before the next token. No partial beam results leave here.
function cancelPrediction() {
  clearTimeout(predictionTimer);
  if (prediction) {
    engine.api.tinytranslate_stream_free(prediction.stream);
    prediction = null;
  }
}

function advancePrediction(finish) {
  try {
    do {
      const ptr = engine.api.tinytranslate_stream_next(prediction.stream);
      if (!ptr) {
        remember(finals, prediction.text, prediction.output);
        cancelPrediction();
        return;
      }
      prediction.output = engine.string(ptr);
    } while (finish);
    predictionTimer = setTimeout(advancePrediction, 0);
  } catch (_) {
    cancelPrediction();
  }
}

function predict(text) {
  try {
    const stream = engine.withBuffers([text], (ptr, len) =>
      engine.api.tinytranslate_stream_new(translator, ptr, len, 0, 4, 0));
    if (!stream) return;
    prediction = { text, stream, output: '' };
    advancePrediction(false);
  } catch (_) {
    cancelPrediction();
  }
}

function translate(text, interim) {
  if (!text.trim() || !translator) return text;
  const beam = interim ? 1 : 4;
  // A stream of previews mustn't evict completed captions. Always use
  // beam 4 for finals, even when a preview had exactly the same input.
  const recent = interim ? previews : finals;
  if (recent.has(text)) return recent.get(text);
  const { api, string, withBuffers } = engine;
  // Parallel beam search can choose different words. Parallelize previews
  // only. Speculative and confirmed finals both use the serial beam-4 path.
  engine.enableThreads(translator, Boolean(interim));
  const output = withBuffers([text], (ptr, len) => {
    // Captions are plain UTF-8 text, including literal angle brackets.
    const result = api.tinytranslate_translate(translator, ptr, len, 0, beam, 0, 0);
    if (!result) throw new Error('TinyTranslate could not translate this caption');
    try {
      return string(result);
    } finally {
      api.tinytranslate_string_free(result);
    }
  });
  remember(recent, text, output);
  return output;
}

async function handle([command, from, to, paragraphs, id, interim], client) {
  const port = client.port;
  const previous = client.preview;
  client.preview = null;
  if (prediction && command === 'translate' && !interim && client.pair === currentPair &&
      baseCode(from) + '/' + baseCode(to) === currentPair && paragraphs[0] === prediction.text) {
    advancePrediction(true);
  }
  cancelPrediction();
  if (command === 'import') {
    if (!engine) engine = await runtime('tinytranslate');
    const languages = Object.fromEntries(translationCodes.map(code => [code, languageName(code)]));
    port.postMessage(['import_reply', languages, engine.api.tinytranslate_version()]);
  } else if (command === 'load_model') {
    client.pair = null;
    await loadPair(from, to);
    client.pair = currentPair;
    port.postMessage(['load_model_reply', 'Model successfully loaded']);
  } else if (command === 'translate') {
    const pair = baseCode(from) + '/' + baseCode(to);
    // Other overlays of the same room may have seen a language switch first.
    if (client.pair !== pair) {
      port.postMessage(['translate_reply', [], id, interim]);
      return;
    }
    if (currentPair !== pair) await loadPair(from, to);
    const start = performance.now();
    const output = paragraphs.map(text => translate(text, interim));
    port.postMessage(['translate_reply', output, id, interim]);
    if (interim && output.length === 1 && translator) {
      const text = paragraphs[0];
      const elapsed = performance.now() - start;
      if (text.length > 120) return;
      client.preview = text;
      // After a small correction, start the interruptible beam earlier.
      // Only a complete, exact text match can supply the final translation.
      if (elapsed < 120 && /[^.][.!?。！？]$/.test(text) && !finals.has(text)) {
        const stable = engine.threads === 1 && previous && text.length >= 14 &&
          previous.startsWith(text.slice(0, Math.ceil(text.length * 0.7)));
        predictionTimer = setTimeout(() => {
          if (engine.threads === 1) return predict(text);
          try { translate(text, false); } catch (_) {} // The real final retries normally.
        }, (stable ? 150 : 720) - elapsed);
      }
    }
  }
}

let tasks = Promise.resolve();
function connect(port) {
  const client = { port, pair: null };
  port.onmessage = ({ data }) => {
    tasks = tasks.then(() => handle(data, client)).catch(error => {
      console.error('TinyTranslate:', error);
      if (data[0] === 'import') port.postMessage(['import_error']);
      if (data[0] === 'load_model') port.postMessage(['load_model_reply', 'Model loading failed. ' + error.message]);
      if (data[0] === 'translate') port.postMessage(['translate_reply', [], data[4], data[5]]);
    });
  };
}
if ('onconnect' in self) self.onconnect = event => connect(event.ports[0]);
else connect(self);
