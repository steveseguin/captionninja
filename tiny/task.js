// Apache-2.0. Based on the worker protocol in the TinyASR and TinyTranslate
// web demos. Each worker has its own stack and thread-local storage.
self.onmessage = ({ data }) => {
  const { module, name, memory, control, stack, tls, spin } = data;
  const api = new WebAssembly.Instance(module, {
    env: { memory, now: () => performance.now() / 1000,
      parallel_for() { throw new Error('Nested parallel operation'); } }
  }).exports;
  api.__stack_pointer.value = stack;
  api.__wasm_init_tls(tls);
  const run = api[name + '_web_task'];
  let step = 0;
  postMessage('ready');
  try {
    for (;;) {
      for (let i = 0; Atomics.load(control, 0) === step; i++) {
        if (i >= spin) Atomics.wait(control, 0, step);
      }
      step = Atomics.load(control, 0);
      const count = control[1], task = control[4], context = control[5];
      for (;;) {
        const i = Atomics.add(control, 2, 1);
        if (i >= count) break;
        run(task, context, i);
      }
      Atomics.add(control, 3, 1);
      Atomics.notify(control, 3);
    }
  } catch (error) {
    Atomics.store(control, 6, 1);
    Atomics.notify(control, 3);
    throw error;
  }
};
