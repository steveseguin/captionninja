// Keep model pack URLs stable across compatible local engine rebuilds.
const revisions = {
  tinyasr: 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84',
  tinytranslate: '7a5531ca12c0712394664dd7dc9f94d888c9a6c5'
};

async function download(url, compressed) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    let response;
    for (let attempt = 0; ; attempt++) {
      response = await fetch(url, {
        signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer'
      });
      if (!compressed || response.status !== 429 || attempt === 2) break;
      // A language pair needs several packs. Retry only the throttled file.
      const after = response.headers.get('Retry-After');
      const delay = !after ? 1000 * (attempt + 1) : /^\d+$/.test(after)
        ? Number(after) * 1000 : Date.parse(after) - Date.now();
      if (!Number.isFinite(delay) || delay > 15000) break;
      if (response.body) response.body.cancel().catch(() => {});
      await new Promise(resolve => setTimeout(resolve, Math.max(250, delay)));
    }
    if (!response.ok) throw new Error('Model download failed (HTTP ' + response.status + ')');
    return await (compressed ? unpack(response) : response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function unpack(response) {
  // Keep the inflater's chunks until the exact allocation size is known.
  // Avoid two full copies when a cold load also writes to Cache Storage.
  const reader = response.body.pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    chunks.push(value);
  }
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
  return { size, stream };
}

// Store decoded packs so a warm start doesn't inflate ~80 MB again. Keep
// existing compressed caches usable offline without downloading a second copy.
async function asset(url, compressed, fallback) {
  let cache;
  try {
    cache = await caches.open('caption-tiny-models-v2');
    // A previous run may have installed only the standard SIMD build.
    // Use it immediately instead of retrying the other download offline.
    for (const key of fallback ? [url, fallback] : [url]) {
      const hit = await cache.match(key);
      if (!hit) continue;
      const size = Number(hit.headers.get('X-Tiny-Bytes'));
      if (compressed && size && hit.body) return { size, stream: hit.body };
      const bytes = await hit.arrayBuffer();
      if (compressed) return bytes;
      try {
        return await WebAssembly.compile(bytes);
      } catch (error) {
        // Older caches may contain an HTML error page served with HTTP 200.
        if (!(error instanceof WebAssembly.CompileError)) throw error;
        await cache.delete(key);
      }
    }
    if (compressed) {
      const prior = await caches.match(url, { cacheName: 'caption-tiny-models-v1' });
      if (prior) return await unpack(prior);
    }
  } catch (_) {}
  const bytes = await download(url, compressed);
  // Compile once, before saving the response or giving it to a worker.
  const result = compressed ? bytes : await WebAssembly.compile(bytes);
  if (cache) {
    const headers = { 'X-Tiny-Bytes': String(compressed ? bytes.size : bytes.byteLength) };
    let body = bytes;
    if (compressed) [body, bytes.stream] = bytes.stream.tee();
    const saved = cache.put(url, new Response(body, { headers })).catch(() => {});
    if (compressed) bytes.saved = saved;
    else await saved;
  }
  return result;
}

export function pack(engine, file) {
  return asset('https://raw.githubusercontent.com/dkaraush/' + engine + '/' +
    revisions[engine] + '/models/' + file + '.gz', true);
}

export async function runtime(name) {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unpack models.');
  function binaryURL(suffix) {
    const url = new URL('../thirdparty/tiny/' + name + suffix + '.wasm', import.meta.url);
    let version = name === 'tinyasr' ? '-cn4' : '-cn3';
    if (suffix === '-mt-relaxed') version = name === 'tinytranslate' ? '-cn2' : '';
    url.searchParams.set('v', revisions[name] + version);
    return url;
  }
  const binary = async suffix => {
    const url = binaryURL(suffix);
    try {
      return await asset(url, false, suffix === '-relaxed' && binaryURL(''));
    } catch (error) {
      // Keep earlier single-threaded builds usable offline. TinyTranslate
      // must use our wrapper, including when restoring a standard SIMD build.
      if (suffix === '-mt-relaxed' || typeof caches === 'undefined' ||
          error instanceof WebAssembly.CompileError) throw error;
      const prior = name === 'tinytranslate'
        ? [['-relaxed', '-cn2'], ['', '-cn2'], ['-relaxed', '-cn1']]
        : [['-relaxed', '-cn3'], ['', '-cn3'], ['-relaxed', '-cn2'], ['-relaxed', '-cn1'], ['-relaxed', ''], ['', '']];
      for (const [build, version] of prior) {
        if (!suffix && build) continue;
        const key = binaryURL(build);
        key.searchParams.set('v', revisions[name] + version);
        try {
          const hit = await caches.match(key, { cacheName: 'caption-tiny-models-v2' });
          if (hit) return await WebAssembly.compile(await hit.arrayBuffer());
        } catch (_) {}
      }
      throw error;
    }
  };
  const imports = { env: { now: () => performance.now() / 1000 } };
  let api;
  // Leave CPU capacity for video and for the other model. Ordinary embeds
  // and non-isolated sites never need shared memory or additional scripts.
  let threads = 1;
  const cores = navigator.hardwareConcurrency || 1;
  if (self.crossOriginIsolated && typeof SharedArrayBuffer === 'function' &&
      typeof Worker === 'function' && cores >= 8 && !(navigator.deviceMemory < 4)) {
    try {
      const [{ parallel }, module] = await Promise.all([import('./parallel.js'), binary('-mt-relaxed')]);
      threads = cores >= 16 ? 4 : 2;
      api = await parallel(name, module, threads);
    } catch (_) {
      threads = 1;
    }
  }
  if (!api) {
    let module;
    try {
      module = await binary('-relaxed');
    } catch (error) {
      if (!(error instanceof WebAssembly.CompileError)) throw error;
      module = await binary('');
    }
    api = new WebAssembly.Instance(module, imports).exports;
  }
  function enableThreads(model, enabled = true) {
    if (threads === 1) return;
    const run = enabled ? api[name + '_web_parallel_for']() : 0;
    api[name + '_set_parallel_for'](model, run, 0, enabled ? threads : 1);
  }
  const alloc = api[name + '_alloc'];
  const free = api[name + '_dealloc'];
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  function string(ptr) {
    if (!ptr) return '';
    const bytes = new Uint8Array(api.memory.buffer);
    const end = bytes.indexOf(0, ptr);
    return decoder.decode(threads > 1 ? bytes.slice(ptr, end) : bytes.subarray(ptr, end));
  }

  // Allocating or calling into Wasm can grow memory, invalidating old views.
  function withBuffers(inputs, call) {
    const buffers = [];
    try {
      for (let bytes of inputs) {
        if (typeof bytes === 'string') bytes = encoder.encode(bytes);
        const ptr = alloc(bytes.length);
        if (!ptr) throw new Error('Insufficient memory for ' + name);
        buffers.push([ptr, bytes.length]);
        new Uint8Array(api.memory.buffer, ptr, bytes.length).set(bytes);
      }
      return call(...buffers.flat());
    } finally {
      for (const [ptr, length] of buffers) free(ptr, length);
    }
  }

  function load(inputs, create) {
    return withBuffers([...inputs, new Uint8Array(512)], (...args) => {
      const ptr = create(...args);
      if (!ptr) throw new Error(string(args[args.length - 2]) || 'Could not load ' + name);
      return ptr;
    });
  }
  // Stream cached packs straight into the Wasm heap. Keep the scratch space
  // alive only until the library has constructed its packed weights.
  async function loadModel(packs, create) {
    // Grow a fresh heap in one step. Repeated growth while both workers
    // unpack weights can exhaust memory on iOS. Free the temporary block
    // immediately so the model loader can reuse those same pages.
    const mib = 1024 * 1024;
    if (threads === 1 && api.memory.buffer.byteLength < 2 * mib) {
      // Approximate peak space for the input packs plus packed weights.
      // Larger language packs can still grow the heap normally.
      const size = (name === 'tinyasr' ? 88 : 78) * mib;
      for (let attempt = 1; attempt <= 5; attempt++) {
        const ptr = alloc(size);
        if (ptr) {
          free(ptr, size);
          break;
        }
        // Let the other worker finish and release its input buffers.
        await new Promise(resolve => setTimeout(resolve, 250 * attempt));
      }
    }
    const blocks = [];
    let model;
    try {
      for (const pack of packs) {
        const size = pack.byteLength || pack.size;
        const ptr = alloc(size);
        if (!ptr) throw new Error('Insufficient memory for ' + name);
        blocks.push([ptr, size]);
        const dest = new Uint8Array(api.memory.buffer, ptr, size);
        if (!pack.stream) {
          dest.set(new Uint8Array(pack));
          continue;
        }
        const reader = pack.stream.getReader();
        let offset = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          dest.set(value, offset);
          offset += value.length;
        }
        if (offset !== size) throw new Error('Incomplete model pack');
      }
      model = load([], (...args) => create(...blocks.flat(), ...args));
    } finally {
      for (const block of blocks) free(...block);
    }
    // A worker may be closed as soon as it reports ready. Finish pending
    // cache writes before then, overlapping them with model construction.
    for (const pack of packs) {
      if (pack.saved) await pack.saved;
    }
    return model;
  }
  return { api, string, withBuffers, load, loadModel, enableThreads, threads };
}
