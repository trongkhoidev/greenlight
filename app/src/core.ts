import init, * as wasm from "../lib/core/greenlight_wasm.js";

let ready: Promise<unknown> | undefined;

/** Loads the suite runner once. It is the same Rust code that the prover runs. */
export async function core(): Promise<typeof wasm> {
  await (ready ??= init().catch((error) => {
    ready = undefined;
    throw error;
  }));
  return wasm;
}
