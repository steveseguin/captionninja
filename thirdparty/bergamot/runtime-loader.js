"use strict";

// Mozilla/Bergamot runtime adapter. MPL 2.0; see the accompanying notice.
// The optional module uses the v0.6.0 fallback's packed weights.
function enableBergamotSimd(compilation, imports) {
    const gemm = imports.wasm_gemm;
    const multiply = gemm.int8_multiply_and_add_bias;
    const prepareBias = gemm.int8_prepare_bias;
    let simd;

    // The fallback packs rows in groups of 16 bytes and columns in eights.
    function packed(width, columns) {
        return width > 0 && width % 16 === 0 && columns > 0 && columns % 8 === 0;
    }
    gemm.int8_multiply_and_add_bias = function (a, sa, za, b, sb, zb, bias, scale, rows, width, columns, out) {
        const run = simd && bias && rows > 0 && packed(width, columns) ? simd.multiply : multiply;
        return run(a, sa, za, b, sb, zb, bias, scale, rows, width, columns, out);
    };
    gemm.int8_prepare_bias = function (b, sa, za, sb, zb, width, columns, bias, out) {
        const run = simd && packed(width, columns) ? simd.prepareBias : prepareBias;
        return run(b, sa, za, sb, zb, width, columns, bias, out);
    };

    compilation.then(function (module) {
        if (!module) return;
        const kernels = new WebAssembly.Instance(module, { env: { memory: imports.env.memory } }).exports;
        // Relaxed SIMD alone does not guarantee unsigned inputs and saturation.
        if (kernels.compatible(255) && kernels.multiply && kernels.prepareBias) {
            simd = kernels;
            console.debug("[Bergamot] Using SIMD dot products");
        }
    }).catch(function () {
        // Keep the engine's original kernels on unsupported runtimes.
    });
}

function loadBergamotRuntime(modernBase, legacyBase) {
    var modern = false;
    try {
        modern = typeof Intl.Segmenter === "function" && WebAssembly.validate(new Uint8Array([
            0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,10,9,1,7,0,65,0,253,15,26,11
        ]));
    } catch (_) {}

    // Compile once per worker. Never wait for the optional module to translate.
    var simdModule;
    if (modern && !WebAssembly.mozIntGemm) {
        simdModule = fetch(modernBase + "int8-simd.wasm").then(function (response) {
            if (!response.ok) throw new Error("HTTP " + response.status);
            return response.arrayBuffer();
        }).then(function (bytes) {
            return WebAssembly.compile(bytes);
        }).catch(function () { return null; });
    }

    function load(useModern, compiledModule) {
        return new Promise(function (resolve, reject) {
            var base = useModern ? modernBase : legacyBase;
            var runtime = {
                isolated: useModern,
                locateFile: function (file) { return base + file; },
                print: function () {},
                printErr: function (message) { console.warn("[Bergamot]", message); },
                onRuntimeInitialized: function () { resolve({ module: runtime, modern: useModern }); },
                onAbort: function (reason) { reject(new Error(String(reason))); }
            };
            if (useModern) {
                // Handle load/compile errors here instead of an uncaught runtime abort.
                runtime.instantiateWasm = function (imports, receiveInstance) {
                    if (simdModule && imports.wasm_gemm) enableBergamotSimd(simdModule, imports);
                    WebAssembly.instantiate(compiledModule, imports).then(function (instance) {
                        receiveInstance(instance, compiledModule);
                    }).catch(reject);
                    return {};
                };
            }
            try {
                if (useModern) {
                    if (typeof loadBergamot !== "function") importScripts(base + "bergamot-translator.js?ver=34");
                    runtime = loadBergamot(runtime);
                } else {
                    self.Module = runtime;
                    importScripts(base + "bergamot-translator-worker.js");
                }
            } catch (error) { reject(error); }
        });
    }

    var preparation = modern ? fetch(modernBase + "bergamot-translator.wasm").then(function (response) {
        if (!response.ok) throw new Error("Translation engine download failed: " + response.status);
        return response.arrayBuffer();
    }).then(function (bytes) {
        return WebAssembly.compile(bytes);
    }) : Promise.resolve(null);

    return preparation.then(function (compiledModule) {
        return load(modern, compiledModule).then(function (engine) {
            if (modern) {
                engine.createModule = function () {
                    return load(true, compiledModule).then(function (next) { return next.module; });
                };
            }
            return engine;
        });
    }).catch(function (error) {
        if (!modern) throw error;
        console.warn("[Bergamot] Using compatibility engine:", error.message);
        return load(false);
    });
}
