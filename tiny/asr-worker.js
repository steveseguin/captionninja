import { pack, runtime } from './runtime.js';
import { speechModel } from './languages.js';

let engine, model, modelFile, session, pcm;
let preview = '';
let skippedSamples = 0;
const FRAME_SIZE = 640; // 40 ms at 16 kHz, from pcm-worklet.js

async function start(locale) {
  const { file, lang } = speechModel(locale);
  if (file !== modelFile) {
    if (model) engine.api.tinyasr_free(model);
    model = modelFile = null;
    const [wasm, speech, vad] = await Promise.all([
      engine || runtime('tinyasr'), pack('tinyasr', file), pack('tinyasr', 'silero_vad.onnx')
    ]);
    engine = wasm;
    model = await engine.loadModel([speech, vad], engine.api.tinyasr_load);
    engine.enableThreads(model);
    modelFile = file;
    if (!pcm) pcm = engine.api.tinyasr_alloc(FRAME_SIZE * 4);
  }
  const api = engine.api;
  // With parallel inference the wall clock varies with helper scheduling.
  // The library's clockless mode estimates decode time from audio duration,
  // keeping the same refresh schedule across fast CPUs. On one thread retain
  // the live clock so slower devices can back off as needed.
  const clock = engine.threads > 1 ? 0 : api.tinyasr_clock();
  // Low CPU mode uses greedy live refreshes but keeps beam 4 at sentence ends.
  session = engine.load([lang + '\0'], (code, length, error, size) =>
    api.tinyasr_session_new(model, code, clock, 4, 1, error, size));
  preview = '';
  skippedSamples = 0;
  postMessage({ type: 'ready' });
}

function text(words) {
  let result = '';
  for (const word of words) {
    if (result && !word.join) result += ' ';
    result += word.text;
  }
  return result;
}

function commit(words) {
  // The decoder can commit two turns together even after a long pause.
  // Use only finalized word boundaries, never freeze or rewrite a preview.
  const offset = skippedSamples / 16;
  let first = 0;
  for (let i = 1; i <= words.length; i++) {
    if (i < words.length && (words[i].join || words[i].start - words[i - 1].end < 1.5)) continue;
    const final = text(first === 0 && i === words.length ? words : words.slice(first, i));
    if (final) {
      postMessage({
        type: 'final', text: final,
        startMs: offset + Math.round(words[first].start * 1000),
        endMs: offset + Math.round(words[i - 1].end * 1000)
      });
    }
    first = i;
  }
}

function results(ptr) {
  // No new text on most frames. The library returns a JSON empty array.
  const bytes = new Uint8Array(engine.api.memory.buffer);
  if (bytes[ptr] === 91 && bytes[ptr + 1] === 93) return;
  // Keep every commit and only the last revision of the open sentence.
  let next = preview;
  for (const event of JSON.parse(engine.string(ptr))) {
    if (event.type === 'commit') {
      commit(event.words);
      preview = next = '';
    } else if (event.type === 'partial') {
      next = text(event.open.concat(event.tail));
    }
  }
  if (next !== preview) postMessage({ type: 'preview', text: next });
  preview = next;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') {
      await start(data.lang);
    } else if (data === 'stop') {
      results(engine.api.tinyasr_session_finish(session));
      engine.api.tinyasr_session_free(session);
      session = null;
      postMessage({ type: 'end' });
    } else if (data.type === 'silence') {
      // The worklet already sent four seconds of zeros. If there is still
      // an open sentence, let the decoder finish it before shifting time.
      let remaining = data.samples;
      if (preview) {
        const api = engine.api;
        new Float32Array(api.memory.buffer, pcm, FRAME_SIZE).fill(0);
        while (preview && remaining >= FRAME_SIZE) {
          results(api.tinyasr_session_push(session, pcm, FRAME_SIZE));
          remaining -= FRAME_SIZE;
        }
      }
      skippedSamples += remaining;
    } else {
      const api = engine.api;
      new Float32Array(api.memory.buffer, pcm, FRAME_SIZE).set(data);
      results(api.tinyasr_session_push(session, pcm, data.length));
      postMessage({ type: 'processed', samples: data.length });
    }
  } catch (error) {
    postMessage({ type: 'error', message: error.message });
    self.close();
  }
};
