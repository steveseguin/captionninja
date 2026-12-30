// Apache-2.0. Host for the parallel_for API in both tiny engines.
export async function parallel(name, module, threads) {
  const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
  // Step, count, next item, completed helpers, task, context, failed.
  const control = new Int32Array(new SharedArrayBuffer(64));
  const helpers = [];
  const spin = 2000;
  let run;
  function parallelFor(count, task, context) {
    control[1] = count;
    control[4] = task;
    control[5] = context;
    Atomics.store(control, 2, 0);
    Atomics.store(control, 3, 0);
    Atomics.add(control, 0, 1);
    Atomics.notify(control, 0);
    for (;;) {
      const i = Atomics.add(control, 2, 1);
      if (i >= count) break;
      run(task, context, i);
    }
    // The caller owns context until every helper has finished this step.
    for (let i = 0; ; i++) {
      const done = Atomics.load(control, 3);
      if (done === helpers.length) return;
      if (i >= spin && (Atomics.load(control, 6) ||
          Atomics.wait(control, 3, done, 10000) === 'timed-out')) {
        throw new Error('Model worker stopped responding');
      }
    }
  }

  const env = { memory, now: () => performance.now() / 1000, parallel_for: parallelFor };
  const api = new WebAssembly.Instance(module, { env }).exports;
  run = api[name + '_web_task'];
  const alloc = api[name + '_alloc'];
  let timer;
  try {
    await new Promise((resolve, reject) => {
      let ready = 0;
      timer = setTimeout(() => reject(new Error('Worker startup timed out')), 5000);
      for (let i = 1; i < threads; i++) {
        const worker = new Worker(new URL('./task.js', import.meta.url));
        helpers.push(worker);
        worker.onerror = worker.onmessageerror = event => {
          event.preventDefault();
          reject(new Error('Could not start model workers'));
        };
        worker.onmessage = () => {
          if (++ready === threads - 1) resolve();
        };
        const size = 1024 * 1024;
        const stack = alloc(size), tls = alloc(api.__tls_size.value);
        if (!stack || !tls) throw new Error('Insufficient worker memory');
        worker.postMessage({ module, name, memory, control, stack: stack + size, tls, spin });
      }
    });
    for (const worker of helpers) worker.onmessage = worker.onerror = worker.onmessageerror = null;
    return { ...api, memory };
  } catch (error) {
    for (const worker of helpers) worker.terminate();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
