/* tslint:disable */
/* eslint-disable */

export function commitment(salt: Uint8Array, solution: Uint8Array): Uint8Array;

/**
 * Returns the solution sealed in a delivery.
 */
export function open(client_secret: Uint8Array, delivery: Uint8Array): Uint8Array;

export function publicKey(secret: Uint8Array): Uint8Array;

/**
 * Returns the most fuel any single case used, or throws with the reason it failed.
 */
export function runSuite(suite: Uint8Array, solution: Uint8Array, seed: Uint8Array, cases: number, fuel_per_case: bigint): bigint;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly commitment: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly open: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly publicKey: (a: number, b: number) => [number, number, number, number];
    readonly runSuite: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: bigint) => [bigint, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
