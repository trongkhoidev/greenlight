#!/bin/sh
# Builds Nethermind's RISC Zero Groth16 verifier from a pinned commit.
# soroban-sdk 25.0.0 to 25.2.x must not be used for ZK contracts, so the patch
# release is pinned as well.
set -eu
out="$(cd "$(dirname "$0")/.." && pwd)/contracts/verifier/groth16_verifier.wasm"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone -q https://github.com/NethermindEth/stellar-risc0-verifier "$work"
cd "$work"
git checkout -q e8ff6ea
cargo update -q -p soroban-sdk --precise 25.3.2
stellar contract build --package groth16-verifier --out-dir "$work/out"
cp "$work/out/groth16_verifier.wasm" "$out"
shasum -a 256 "$out"
