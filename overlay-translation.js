// MPL-2.0. &tprovider=tinytranslate selects local TinyTranslate instead of Bergamot.
function createOverlayTranslator(params, target, options) {
  const providers = window.CaptionTranslationProviders;
  const config = providers ? providers.resolveConfig(params) : {
    autoDetect: params.has('autodetect') || params.get('fromlang') === 'auto'
  };
  let source = config.autoDetect ? 'auto' : (params.get('fromlang') || 'en');
  const tiny = config.provider === 'tinytranslate' && !config.forceLocal;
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
  let waitingPreview;
  let worker;
  let requestedSource;
  let requestedModel = 0;
  let loadedModel = 0;
  let replyTimer;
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
    startLocalWorker();
  }

  function tinyWorker(allowSharing) {
    const script = 'tiny/translate-worker.js';
    const room = params.get('room') || params.get('ROOM');
    const dedicated = () => new Worker(script, { type: 'module' });
    if (!allowSharing || !room || !window.SharedWorker) return dedicated();

    // Multiple views of a room can use one model. Every view has its own
    // port, queue and request IDs. Never broadcast a caption to other views.
    let shared;
    try {
      shared = new SharedWorker(script, { type: 'module', name: JSON.stringify([room, target]) });
    } catch (_) {
      return dedicated();
    }
    let channel = shared.port;
    let startup = [];
    const client = {
      postMessage(message) {
        if (startup) startup.push(message);
        channel.postMessage(message);
      },
      terminate() {
        clearTimeout(timer);
        shared.onerror = channel.onmessage = channel.onerror = null;
        if (channel === shared.port) channel.close();
        else channel.terminate();
      }
    };
    // Some embedded browsers expose SharedWorker but reject module scripts.
    // Replay startup only if there hasn't been a single reply yet.
    function fallback() {
      if (!startup) return client.onerror();
      client.terminate();
      try {
        channel = dedicated();
        channel.onmessage = client.onmessage;
        channel.onerror = client.onerror;
        for (const message of startup) channel.postMessage(message);
        startup = null;
      } catch (_) {
        client.onerror();
      }
    }
    const timer = setTimeout(fallback, 5000);
    shared.onerror = fallback;
    channel.onmessage = event => {
      clearTimeout(timer);
      startup = null;
      client.onmessage(event);
    };
    return client;
  }

  function startLocalWorker(allowSharing = true) {
    requestedSource = null;
    requestedModel = loadedModel = 0;
    worker = tiny ? tinyWorker(allowSharing) : new Worker('worker.js?ver=35');
    worker.onmessage = function (event) {
      const [command, result, id] = event.data;
      if (command === 'import_error') {
        options.status('Local translation unavailable');
        stopLocalWorker();
      } else if (command === 'import_reply') {
        // Without an explicit source, wait for the caption's language before
        // downloading TinyTranslate's encoder and vocabulary.
        if (!tiny || params.has('fromlang')) loadModel();
      } else if (command === 'load_model_reply') {
        loadedModel++;
        options.status(result);
        watchLocalReplies();
      } else if (command === 'translate_reply' && localReplies.has(id)) {
        // worker.js processes messages serially. A later reply means the
        // worker skipped the earlier caption. Display its original text.
        for (const [key, request] of localReplies) {
          localReplies.delete(key);
          request.resolve(key === id ? result : null);
          if (key === id) break;
        }
        watchLocalReplies();
        if (!localReplies.size && waitingPreview) {
          const data = waitingPreview;
          waitingPreview = null;
          translateCaption(data);
        }
      }
    };
    worker.onerror = function () {
      options.status('Translation worker failed');
      stopLocalWorker();
    };
    worker.postMessage(['import']);
  }

  function clearLocalReplies() {
    waitingPreview = null;
    clearTimeout(replyTimer);
    replyTimer = null;
    for (const request of localReplies.values()) request.resolve(null);
    localReplies.clear();
  }

  function stopLocalWorker() {
    clearLocalReplies();
    worker.onmessage = worker.onerror = null;
    worker.terminate();
    worker = null;
  }

  function recoverLocalWorker() {
    stopLocalWorker();
    startLocalWorker(false);
  }

  function watchLocalReplies() {
    // Allow time for model downloads. New captions must not extend the
    // deadline for a translation that is already blocking the queue.
    clearTimeout(replyTimer);
    const first = localReplies.values().next().value;
    replyTimer = first && first.model <= loadedModel ? setTimeout(recoverLocalWorker, 30000) : null;
  }

  function sameLanguage() {
    return !config.autoDetect && source.split('-')[0].toLowerCase() === target.toLowerCase();
  }

  // The worker processes commands in order. A caption can arrive before import_reply.
  function loadModel() {
    if (requestedSource === source || sameLanguage()) return;
    requestedSource = source;
    options.status('Installing model...');
    requestedModel++;
    worker.postMessage(['load_model', source, target]);
  }

  function translateLocal(text, id, interim) {
    loadModel();
    return new Promise(function (resolve) {
      worker.postMessage(['translate', source, target, text.split('\n'), id, interim]);
      localReplies.set(id, { resolve, model: requestedModel });
      if (localReplies.size === 1) watchLocalReplies();
    });
  }

  async function translateRemote(text, from, id, interim) {
    const autoDetect = config.autoDetect || from === 'auto';
    const key = providers.buildCacheKey(config, text, from, target, autoDetect);
    if (!autoDetect) {
      const cached = cache.get(key);
      if (cached && Date.now() - cached.timestamp < CACHE_DURATION) return cached.translation;
    }

    const request = { controller: new AbortController(), timer: null, ceiling: null };
    if (!interim) {
      // A lone (or entirely stalled) final must eventually display its
      // original. Preserve the shorter head-of-line deadline below, and
      // allow slow healthy providers at least 30s or three configured waits.
      request.ceiling = setTimeout(() => request.controller.abort(), Math.max(30000, config.timeoutMs * 3));
      pendingRequests.set(id, request);
    }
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
      clearTimeout(request.ceiling);
      pendingRequests.delete(id);
    }
  }

  function translateCaption(data) {
    if (data.c === true && data.final === '') {
      // Clear immediately, even if an earlier translation is still pending.
      clearedThrough = nextId;
      lastFinal = Promise.resolve();
      for (const request of pendingRequests.values()) {
        clearTimeout(request.timer);
        clearTimeout(request.ceiling);
        request.controller.abort();
      }
      pendingRequests.clear();
      clearLocalReplies();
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
    // Keep at most one pending TinyTranslate preview. Finals always go
    // straight into the ordered queue, even when the text is identical.
    if (tiny) {
      waitingPreview = null;
      if (interim && localReplies.size) {
        waitingPreview = data;
        return;
      }
    }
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
        paragraphs = await translateLocal(text, id, interim);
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
  }
  return translateCaption;
}
