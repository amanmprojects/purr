/**
 * bun.wasm singleton loader + transform ABI.
 *
 * Bun's actual Rust transpiler compiled to wasm32-wasip1, driven through a
 * hand-written WASI shim. Same approach as Burrow (MIT).
 *
 * ABI (little-endian u32s):
 *   bun_wasm_alloc(len) -> ptr
 *   bun_wasm_transform(ptr, len, loader) -> resultPtr  // 0=js 1=jsx 2=ts 3=tsx
 *   struct at resultPtr: ok@0, payloadPtr@4, payloadLen@8, cap@12
 *   ok=1 -> transpiled ESM; ok=0 -> UTF-8 diagnostics
 *   bun_wasm_result_free(resultPtr); bun_wasm_free(ptr, len)
 */

import { makeEnvProxy, makeWasi } from './wasi-shim';

/** 0=js, 1=jsx, 2=ts, 3=tsx */
export type BunLoader = 0 | 1 | 2 | 3;

export type TranspileResult =
  | { ok: true; code: string }
  | { ok: false; error: string };

export interface BunWasmExports {
  memory: WebAssembly.Memory;
  bun_wasm_alloc(len: number): number;
  bun_wasm_transform(ptr: number, len: number, loader: number): number;
  bun_wasm_result_free(resultPtr: number): void;
  bun_wasm_free(ptr: number, len: number): void;
  _initialize?(): void;
  __wasm_call_ctors?(): void;
  mi_process_init?(): void;
  mi_thread_init?(): void;
}

const WASM_URL = '/bun.wasm';

function initializeModule(exports: BunWasmExports): void {
  exports._initialize?.();
  exports.__wasm_call_ctors?.();
  exports.mi_process_init?.();
  exports.mi_thread_init?.();
}

type WasmBoot = {
  promise: Promise<BunWasmExports> | null;
};

const boot: WasmBoot = (() => {
  const g = globalThis as typeof globalThis & { __purrBunWasm?: WasmBoot };
  if (!g.__purrBunWasm) {
    g.__purrBunWasm = { promise: null };
  }
  return g.__purrBunWasm;
})();

/** Idempotent: loads + initializes the bun.wasm singleton. */
export function ready(): Promise<void> {
  return loadWasm().then(() => undefined);
}

function loadWasm(): Promise<BunWasmExports> {
  if (boot.promise === null) {
    boot.promise = fetchWasmBytes().then(instantiateBunWasm);
    boot.promise.catch(() => {
      boot.promise = null;
    });
  }
  return boot.promise;
}

async function fetchWasmBytes(): Promise<ArrayBuffer> {
  const response = await fetch(WASM_URL);
  if (!response.ok) {
    throw new Error(`[toolchain] fetching ${WASM_URL} failed: HTTP ${response.status}`);
  }
  return response.arrayBuffer();
}

export async function instantiateBunWasm(
  bytes: ArrayBuffer | Uint8Array,
): Promise<BunWasmExports> {
  const wasi = makeWasi({
    onStdout: (text) => console.log('[bun.wasm]', text),
    onStderr: (text) => console.warn('[bun.wasm]', text),
  });
  const { instance } = await WebAssembly.instantiate(bytes as ArrayBuffer, {
    wasi_snapshot_preview1: wasi.imports,
    env: makeEnvProxy(),
  } as unknown as WebAssembly.Imports);
  const exports = instance.exports as unknown as BunWasmExports;
  if (
    typeof exports.bun_wasm_transform !== 'function' ||
    typeof exports.bun_wasm_alloc !== 'function'
  ) {
    throw new Error('[toolchain] bun.wasm is missing transform exports — wrong wasm file?');
  }
  wasi.setMemory(exports.memory);
  initializeModule(exports);
  return exports;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

/**
 * Synchronous transform against an already-instantiated module.
 * No await between alloc and free, so calls can't interleave.
 */
export function transformWith(
  wasm: BunWasmExports,
  source: string,
  loader: BunLoader,
): TranspileResult {
  const src = utf8Encoder.encode(source);
  const allocLen = Math.max(src.length, 1);
  const srcPtr = wasm.bun_wasm_alloc(allocLen);
  if (srcPtr === 0) return { ok: false, error: 'bun.wasm: allocation failed' };
  new Uint8Array(wasm.memory.buffer, srcPtr, src.length).set(src);
  const resultPtr = wasm.bun_wasm_transform(srcPtr, src.length, loader);
  try {
    if (resultPtr === 0) return { ok: false, error: 'bun.wasm: transform returned no result' };
    const view = new DataView(wasm.memory.buffer);
    const ok = view.getUint32(resultPtr + 0, true) === 1;
    const payloadPtr = view.getUint32(resultPtr + 4, true);
    const payloadLen = view.getUint32(resultPtr + 8, true);
    const payload = utf8Decoder.decode(
      new Uint8Array(wasm.memory.buffer, payloadPtr, payloadLen),
    );
    return ok ? { ok: true, code: payload } : { ok: false, error: payload };
  } finally {
    if (resultPtr !== 0) wasm.bun_wasm_result_free(resultPtr);
    wasm.bun_wasm_free(srcPtr, allocLen);
  }
}

/** Lazy-loads the singleton and transpiles. */
export async function transpileSource(
  source: string,
  loader: BunLoader,
): Promise<TranspileResult> {
  const wasm = await loadWasm();
  return transformWith(wasm, source, loader);
}
