// MPL-2.0. Caption overlays using Mozilla/Bergamot or a remote translation provider.
function createOverlayTranslator(params, target, options) {
  const providers = window.CaptionTranslationProviders;
  const config = providers ? providers.resolveConfig(params) : {
    autoDetect: params.has('autodetect') || params.get('fromlang') === 'auto'
  };
  let source = config.autoDetect ? 'auto' : (params.get('fromlang') || 'en');
  let remote = providers && providers.canUseRemoteProvider(config);
  if (remote && config.provider === 'google' && !config.googleApiKey) {
    remote = false;
    options.status('Google provider requires API key');
  }

  const messageHistory = [];
  const contextSize = parseInt(params.get('contextsize')) || 2;
  const cache = new Map();
  const CACHE_DURATION = 24 * 60 * 60 * 1000;
  const pendingRequests = new Map();
  const localReplies = new Map();
  let worker;
  let requestedSource;
  let nextId = 0;
  let latestReady = 0;
  let clearedThrough = 0;
  let lastFinal = Promise.resolve();

  if (remote) {
    setInterval(function () {
      const now = Date.now();
      for (const [key, entry] of cache) {
        if (now - entry.timestamp > CACHE_DURATION) cache.delete(key);
      }
    }, 60 * 60 * 1000);
  } else if (!providers && !params.has('forcelocal') && (params.get('googlekey') || params.get('gkey'))) {
    options.status('Translation provider unavailable');
  } else if (config.autoDetect) {
    options.status('Auto-detect requires remote provider');
  } else if (window.Worker) {
    worker = new Worker('worker.js?ver=33');
    worker.onmessage = function (event) {
      const [command, result, id] = event.data;
      if (command === 'import_reply') {
        loadModel();
      } else if (command === 'load_model_reply') {
        options.status(result);
      } else if (command === 'translate_reply' && localReplies.has(id)) {
        const resolve = localReplies.get(id);
        localReplies.delete(id);
        resolve(result);
      }
    };
    worker.onerror = function () {
      options.status('Translation worker failed');
      for (const resolve of localReplies.values()) resolve(null);
      localReplies.clear();
      worker.terminate();
      worker = null;
    };
    worker.postMessage(['import']);
  }

  function sameLanguage() {
    return !config.autoDetect && source.split('-')[0].toLowerCase() === target.toLowerCase();
  }

  // The worker processes commands in order. A caption can arrive before import_reply.
  function loadModel() {
    if (requestedSource === source || sameLanguage()) return;
    requestedSource = source;
    options.status('Installing model...');
    worker.postMessage(['load_model', source, target]);
  }

  function translateLocal(text, id) {
    loadModel();
    return new Promise(function (resolve) {
      worker.postMessage(['translate', source, target, text.split('\n'), id]);
      localReplies.set(id, resolve);
    });
  }

  async function translateRemote(text, from, id, interim) {
    const autoDetect = config.autoDetect || from === 'auto';
    const key = providers.buildCacheKey(config, text, from, target, autoDetect);
    if (!autoDetect) {
      const cached = cache.get(key);
      if (cached && Date.now() - cached.timestamp < CACHE_DURATION) return cached.translation;
    }

    const request = { controller: new AbortController(), timer: null };
    if (!interim) pendingRequests.set(id, request);
    try {
      const settings = Object.assign({}, config, { autoDetect });
      const result = await providers.translateText(settings, text, from, target, { signal: request.controller.signal });
      if (!result || !result.translatedText) return null;
      if (!autoDetect) {
        cache.set(key, { translation: result.translatedText, timestamp: Date.now() });
      }
      return result.translatedText;
    } finally {
      clearTimeout(request.timer);
      pendingRequests.delete(id);
    }
  }

  return function translateCaption(data) {
    if (data.c === true && data.final === '') {
      // Clear immediately, even if an earlier translation is still pending.
      clearedThrough = nextId;
      lastFinal = Promise.resolve();
      for (const request of pendingRequests.values()) request.controller.abort();
      pendingRequests.clear();
      for (const resolve of localReplies.values()) resolve(null);
      localReplies.clear();
      options.onCaption(data);
      return;
    }
    if (typeof data.ln === 'string' && data.ln) {
      const language = data.ln.split('-')[0];
      if (options.useContext && language.toLowerCase() !== source.split('-')[0].toLowerCase()) {
        messageHistory.length = 0;
      }
      source = language;
    }
    const original = data.final;
    const interim = Boolean(data.interm);
    let text = original || data.interm;
    if (typeof text !== 'string' || !text.trim()) return;
    if (options.useContext && original) {
      messageHistory.push(original);
      if (messageHistory.length > contextSize + 1) messageHistory.shift();
      text = messageHistory.join(' ');
    }

    // Run requests concurrently, but display finals in arrival order, including
    // repeated captions, cache hits and captions already in the target language.
    const id = ++nextId;
    const previousFinal = lastFinal;
    async function deliver() {
      let translation;
      let paragraphs;
      if (remote && (options.translateSameLanguage || !sameLanguage())) {
        try {
          translation = await translateRemote(text, source, id, interim);
        } catch (error) {
          if (id <= clearedThrough) return;
          console.error('Remote translation failed:', error);
          options.status('Translation error: ' + error.message);
        }
      } else if (worker && !sameLanguage()) {
        paragraphs = await translateLocal(text, id);
        if (paragraphs && paragraphs.join('').trim()) {
          translation = paragraphs.join('<br /><br />');
        }
      }

      const completedAt = performance.now();
      if (!interim && remote) {
        // Only time out a stalled request once it blocks a finished caption.
        for (const [earlierId, request] of pendingRequests) {
          if (earlierId >= id) break;
          if (!request.timer) request.timer = setTimeout(() => request.controller.abort(), config.timeoutMs);
        }
      }
      latestReady = Math.max(latestReady, id);
      await previousFinal;
      if (id <= clearedThrough || (interim && id < latestReady)) return;
      if (translation) {
        if (original) data.final = translation;
        else data.interm = translation;
      }
      options.onCaption(data);
      if (translation && original && !interim && options.onTranslation) {
        options.onTranslation(paragraphs ? paragraphs.join(' ') : translation, original, completedAt);
      }
    }

    const done = deliver().catch(error => console.error('Caption display failed:', error));
    if (!interim) lastFinal = done;
    return done;
  };
}
