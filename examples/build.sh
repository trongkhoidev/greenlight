#!/bin/sh
# Rebuilds examples/wasm. The suite hashes on testnet refer to the committed files.
set -eu
cd "$(dirname "$0")"
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/*_suite.wasm \
   target/wasm32-unknown-unknown/release/*_solution.wasm \
   target/wasm32-unknown-unknown/release/*_wrong.wasm wasm/
