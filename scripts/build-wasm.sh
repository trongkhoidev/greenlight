#!/bin/sh
# Rebuilds app/lib/core, the browser build of crates/core.
# Needs wasm-bindgen-cli in the version that crates/wasm/Cargo.toml pins.
set -eu
cd "$(dirname "$0")/../crates/wasm"
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir ../../app/lib/core \
  target/wasm32-unknown-unknown/release/greenlight_wasm.wasm
