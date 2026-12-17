// https://github.com/mozilla/translate - MPL 2.0 - Mozilla
// Only the direct model or the two models in the current route are kept.
var translationModels = new Map();
var createModule;
var initialModule;
var legacyService;
var modernEngine = false;
var engineInitialization;
var lastTranslation = null;

const BERGAMOT_RUNTIME_BASE = new URL("thirdparty/bergamot/", self.location.href).href;
const MODEL_REGISTRY = "registry.json";
const LOCAL_MODEL_ROOT = new URL("models", self.location.href).pathname;
const REMOTE_MODEL_ROOT = "https://googlestorage.vdo.workers.dev/corsproxy/?apiurl=";
var rootURL = LOCAL_MODEL_ROOT;
let version = null;
let modelRegistry = null;

function initializeEngine() {
  if (!engineInitialization) {
    engineInitialization = Promise.resolve().then(function () {
      importScripts(BERGAMOT_RUNTIME_BASE + "runtime-loader.js?ver=34");
      return loadBergamotRuntime(BERGAMOT_RUNTIME_BASE + "v0.6.0/", new URL("./", self.location.href).href);
    }).then(async function (engine) {
      initialModule = engine.module;
      createModule = engine.createModule;
      modernEngine = engine.modern;
      await initModelRegistry();
      postMessage(["import_reply", modelRegistry, version]);
    });
  }
  return engineInitialization;
}

const log = (message) => {
  console.debug(message);
}

const initModelRegistry = async () => {
  // Subdirectory installs may also share the host's original /models folder.
  const candidates = new Set([LOCAL_MODEL_ROOT, "/models", REMOTE_MODEL_ROOT]);
  let lastError = null;

  for (const candidateRoot of candidates) {
    try {
      let resp = await fetch(`${candidateRoot}/latest.txt`);
      if (!resp.ok) {
        throw Error(`Unable to fetch latest.txt from '${candidateRoot}': HTTP ${resp.status}`);
      }
      const candidateVersion = (await resp.text()).trim();
      if (!candidateVersion) {
        throw Error(`Version file from '${candidateRoot}' is empty`);
      }

      resp = await fetch(`${candidateRoot}/${candidateVersion}/${MODEL_REGISTRY}`);
      if (!resp.ok) {
        throw Error(`Unable to fetch registry.json from '${candidateRoot}': HTTP ${resp.status}`);
      }

      const candidateRegistry = await resp.json();
      rootURL = candidateRoot;
      version = candidateVersion;
      modelRegistry = candidateRegistry;

      if (candidateRoot !== REMOTE_MODEL_ROOT) {
        log(`Using local model root '${candidateRoot}' (version ${version})`);
      } else {
        console.warn(`Local models unavailable; falling back to remote model root '${REMOTE_MODEL_ROOT}' (version ${version})`);
      }
      return;
    } catch (error) {
      lastError = error;
      console.warn(`Model root '${candidateRoot}' init failed: ${error.message}`);
    }
  }

  throw lastError || Error("Unable to initialize model registry");
}

const isExprimental = (from, to) => {
  return `${from}${to}` in modelRegistry && modelRegistry[`${from}${to}`]["model"].modelType === "dev"
}

// Keep import, model loading and captions in order while the model downloads.
var translationTasks = Promise.resolve();
onmessage = function(e) {
  translationTasks = translationTasks.then(function () {
    return handleTranslationMessage(e);
  }).catch(function (error) {
    console.error("Translation worker failed:", error);
  });
};

async function handleTranslationMessage(e) {
  const command = e.data[0];
  log(`Message '${command}' received from main script`);
  let result = "";
  if (command === 'import') {
      try {
        await initializeEngine();
      } catch (error) {
        console.error("Translation engine failed to start:", error);
        postMessage(["import_error"]);
      }
  } else if (command === 'load_model') {
      lastTranslation = null;
      let start = Date.now();
      let from = e.data[1];
      let to = e.data[2];
      try {
        await constructTranslationModel(from, to);
        log(`Model '${from}${to}' successfully constructed. Time taken: ${(Date.now() - start) / 1000} secs`);
        result = "Model successfully loaded";
        if (isExprimental(from, to) || isExprimental(from, 'en') || isExprimental('en', to)) {
          result +=  ". This model is experimental"
        }
      } catch (error) {
        log(`Model '${from}${to}' construction failed: '${error.message}'`);
        releaseUnusedModels([]);
        result = "Model loading failed";
      }
      log(`'${command}' command done, Posting message back to main script`); 
      postMessage([`${command}_reply`, result]);
  } else if (command === 'translate') {
      const from = e.data[1];
      const to = e.data[2];
      const inputParagraphs = e.data[3];
	  const meta = e.data[4] || null;
	  const interm = e.data[5] || false;
	  
      try {
        if (lastTranslation && lastTranslation.from === from && lastTranslation.to === to &&
            lastTranslation.input.length === inputParagraphs.length &&
            inputParagraphs.every((text, i) => text === lastTranslation.input[i])) {
          result = lastTranslation.output;
        } else {
          // A final caption often repeats the last preview. Reuse only the
          // complete request, since changing its context can change the words.
          lastTranslation = null;
          result = translate(from, to, inputParagraphs);
          if (result.length && result.every(text => text.trim()) &&
              inputParagraphs.length <= 16 && inputParagraphs.every(text => text.length <= 1024)) {
            lastTranslation = { from, to, input: inputParagraphs, output: result };
          }
        }
      } catch (error) {
        log(`Error: ${error.message}`);
      }
      postMessage([`${command}_reply`, result, meta, interm ]);
  }
}

const getRemoteFallbackURL = (url) => {
  if (rootURL === REMOTE_MODEL_ROOT || !url.startsWith(rootURL + "/")) {
    return null;
  }
  return `${REMOTE_MODEL_ROOT}${url.slice(rootURL.length)}`;
}

// This function downloads file from a url and returns the array buffer
const downloadAsArrayBuffer = async(url, asset) => {
  let cache = null;
  let cacheLookupExpired = false;
  let cacheLookupTimer;
  try {
    // The cache is optional. Its storage operations cannot be aborted, so
    // ignore late results and let the independently timed fetch proceed.
    const cacheLookupDeadline = new Promise(resolve => {
      cacheLookupTimer = setTimeout(() => {
        cacheLookupExpired = true;
        resolve(null);
      }, 5000);
    });
    const readCache = async () => {
      const opened = await caches.open("caption-translation-models-v1");
      if (cacheLookupExpired) return null;
      cache = opened;
      const cached = await cache.match(url);
      if (cacheLookupExpired || !cached) return null;
      const buffer = await cached.arrayBuffer();
      if (cacheLookupExpired) return null;
      // A fresh verified write replaces a corrupt entry. Don't delete here:
      // a late deletion could remove an entry already repaired by a fetch.
      return await verifyModelBuffer(buffer, asset) ? buffer : null;
    };
    const cachedBuffer = await Promise.race([readCache(), cacheLookupDeadline]);
    if (cachedBuffer) return cachedBuffer;
  } catch (_) {
    // Storage failure is a cache miss, not a model failure.
  } finally {
    clearTimeout(cacheLookupTimer);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  let buffer;
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw Error(`Downloading ${url} failed: HTTP ${response.status} - ${response.statusText}`);
    }
    buffer = await response.arrayBuffer();
  } catch (primaryError) {
    const fallbackURL = getRemoteFallbackURL(url);
    if (!fallbackURL) {
      throw primaryError;
    }

    console.warn(`Local model asset unavailable; retrying via remote proxy: ${url}`);
    const fallbackResponse = await fetch(fallbackURL, { signal: controller.signal });
    if (!fallbackResponse.ok) {
      throw Error(`Downloading ${url} failed locally and remote fallback failed (${fallbackURL}): HTTP ${fallbackResponse.status} - ${fallbackResponse.statusText}`);
    }
    buffer = await fallbackResponse.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }

  if (!await verifyModelBuffer(buffer, asset)) throw Error(`Translation model verification failed: ${url}`);
  if (cache) {
    // A verified model can load even if writing it to the browser cache is slow.
    try { void cache.put(url, new Response(buffer)).catch(() => {}); } catch (_) {}
  }
  return buffer;
}

const verifyModelBuffer = async (buffer, asset) => {
  if (!asset || buffer.byteLength !== asset.size) return false;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return hash === asset.expectedSha256Hash;
}

// This function constructs and initializes the AlignedMemory from the array buffer and alignment size
const prepareAlignedMemoryFromBuffer = (Module, buffer, alignmentSize) => {
  var byteArray = new Int8Array(buffer);
  log(`Constructing Aligned memory. Size: ${byteArray.byteLength} bytes, Alignment: ${alignmentSize}`);
  var alignedMemory = new Module.AlignedMemory(byteArray.byteLength, alignmentSize);
  log(`Aligned memory construction done`);
  const alignedByteArrayView = alignedMemory.getByteArrayView();
  alignedByteArrayView.set(byteArray);
  log(`Aligned memory initialized`);
  return alignedMemory;
}

const releaseUnusedModels = route => {
  for (const [key, entry] of translationModels) {
    if (modernEngine && route.some(([a, b]) => a + b === key)) continue;
    entry.model.delete();
    entry.list.delete();
    entry.owned.forEach(memory => memory.delete());
    if (modernEngine) entry.service.delete();
    translationModels.delete(key);
  }
}

const constructTranslationModel = async (from, to) => {
  const route = from !== 'en' && to !== 'en' ? [[from, 'en'], ['en', to]] : [[from, to]];
  releaseUnusedModels(route);
  // Fetch both legs concurrently. Do not install late downloads after a failure.
  const missing = route.filter(([a, b]) => !translationModels.has(a + b));
  const downloads = await Promise.all(missing.map(([a, b]) => downloadModel(a, b)));
  for (const files of downloads) {
    // Each modern model gets its own memory but shares the compiled Wasm code.
    const runtime = initialModule || await createModule();
    if (modernEngine) initialModule = null;
    if (!modernEngine && !legacyService) legacyService = new runtime.BlockingService({});
    const service = modernEngine ? new runtime.BlockingService({ cacheSize: 0 }) : legacyService;
    constructTranslationModelInvolvingEnglish(runtime, service, files);
  }
}

const downloadModel = async (from, to) => {
  const languagePair = from + to;
  const commonPath = `${rootURL}/${version}/${languagePair}`;
  const assets = modelRegistry[languagePair];
  const assetURL = asset => asset.url || `${commonPath}/${asset.name}`;
  const files = [assets.model, assets.lex];
  if (assets.srcvocab && assets.trgvocab) {
    files.push(assets.srcvocab);
    if (assetURL(assets.srcvocab) !== assetURL(assets.trgvocab)) files.push(assets.trgvocab);
  } else {
    files.push(assets.vocab);
  }
  const [modelBuffer, shortListBuffer, ...downloadedVocabBuffers] = await Promise.all(
    files.map(asset => downloadAsArrayBuffer(assetURL(asset), asset))
  );
  return { from, to, modelBuffer, shortListBuffer, downloadedVocabBuffers };
}

const constructTranslationModelInvolvingEnglish = (Module, service, files) => {
  const { from, to, modelBuffer, shortListBuffer, downloadedVocabBuffers } = files;
  const languagePair = from + to;

  /*Set the Model Configuration as YAML formatted string.
    For available configuration options, please check: https://marian-nmt.github.io/docs/cmd/marian-decoder/
    Vocab files are re-used in both translation directions for some models
    const vocabLanguagePair = from === "en" ? `${to}${from}` : languagePair;
    const modelConfig = `models:
      - /${languagePair}/model.${languagePair}.intgemm.alphas.bin
      vocabs:
      - /${languagePair}/vocab.${vocabLanguagePair}.spm
      - /${languagePair}/vocab.${vocabLanguagePair}.spm
      beam-size: 1
      normalize: 1.0
      word-penalty: 0
      max-length-break: 128
      mini-batch-words: 1024
      workspace: 128
      max-length-factor: 2.0
      skip-cost: true
      cpu-threads: 0
      quiet: true
      quiet-translation: true
      shortlist:
          - /${languagePair}/lex.${languagePair}.s2t
          - 50
          - 50
      `;
      */

  // TODO: gemm-precision: int8shiftAlphaAll (for the models that support this)
  // DONOT CHANGE THE SPACES BETWEEN EACH ENTRY OF CONFIG
  const modelConfig = `beam-size: 1
normalize: 1.0
word-penalty: 0
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
skip-cost: true
cpu-threads: 0
quiet: true
quiet-translation: true
gemm-precision: int8shiftAll
`;

  const alignedModelMemory = prepareAlignedMemoryFromBuffer(Module, modelBuffer, 256);
  const alignedShortlistMemory = prepareAlignedMemoryFromBuffer(Module, shortListBuffer, 64);
  const alignedVocabsMemoryList = new Module.AlignedMemoryList;
  const owned = [alignedModelMemory, alignedShortlistMemory];
  for (const item of downloadedVocabBuffers) {
    const alignedMemory = prepareAlignedMemoryFromBuffer(Module, item, 64);
    owned.push(alignedMemory);
    alignedVocabsMemoryList.push_back(alignedMemory);
  }

  log(`Aligned model memory size: ${alignedModelMemory.size()}`);
  log(`Aligned shortlist memory size: ${alignedShortlistMemory.size()}`);

  log(`Translation Model config: ${modelConfig}`);
  try {
    const translationModel = modernEngine
      ? new Module.TranslationModel(from.replace(/_/g, "-"), to.replace(/_/g, "-"), modelConfig, alignedModelMemory, alignedShortlistMemory, alignedVocabsMemoryList, null)
      : new Module.TranslationModel(modelConfig, alignedModelMemory, alignedShortlistMemory, alignedVocabsMemoryList);
    translationModels.set(languagePair, {
      Module, service, model: translationModel, list: alignedVocabsMemoryList, owned
    });
  } catch (error) {
    alignedVocabsMemoryList.delete();
    owned.forEach(memory => memory.delete());
    throw error;
  }
}

const translate = (from, to, paragraphs) => {
  // If none of the languages is English then perform translation with
  // English as a pivot language.
  if (from !== 'en' && to !== 'en') {
    log(`Translating '${from}${to}' via pivoting: '${from}en' -> 'en${to}'`);
    let translatedParagraphsInEnglish = translateInvolvingEnglish(from, 'en', paragraphs);
    return translateInvolvingEnglish('en', to, translatedParagraphsInEnglish);
  }
  else {
    log(`Translating '${from}${to}'`);
    return translateInvolvingEnglish(from, to, paragraphs);
  }
}

const translateInvolvingEnglish = (from, to, paragraphs) => {
  const languagePair = `${from}${to}`;
  if (!translationModels.has(languagePair)) {
    throw Error(`Please load translation model '${languagePair}' before translating`);
  }
  const { Module, service, model } = translationModels.get(languagePair);
  const responseOptions = modernEngine ? new Module.VectorResponseOptions() : new Module.ResponseOptions();
  const input = new Module.VectorString();
  let result;
  try {
    paragraphs.forEach(paragraph => {
      if (!paragraph.trim()) return;
      input.push_back(paragraph.trim());
      if (modernEngine) responseOptions.push_back({ qualityScores: false, alignment: false, html: false });
    });
    result = service.translate(model, input, responseOptions);
    const translatedParagraphs = [];
    for (let i = 0; i < result.size(); i++) {
      const response = result.get(i);
      try { translatedParagraphs.push(response.getTranslatedText()); }
      finally { response.delete(); }
    }
    return translatedParagraphs;
  } finally {
    if (result) result.delete();
    responseOptions.delete();
    input.delete();
  }
}
