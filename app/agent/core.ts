import { readFileSync } from "node:fs";
import { initSync } from "../lib/core/greenlight_wasm.js";

initSync({
  module: readFileSync(new URL("../lib/core/greenlight_wasm_bg.wasm", import.meta.url)),
});

export * from "../lib/core/greenlight_wasm.js";
