#!/bin/sh
# Builds Nethermind's RISC Zero Groth16 verifier from a pinned commit, with the
# parameters of RISC Zero 3.2.0.
#
# The pinned commit ships the 3.0.0 parameters. RISC Zero 3.2.0 fixed three
# soundness bugs, and verifiers with older parameters accept forged proofs:
# https://github.com/risc0/risc0/releases/tag/v3.2.0
#
# The values in parameters.json come from risc0-groth16 3.0.7 and
# risc0-circuit-recursion 4.2.0. They are right if the contract reports the
# selector that RISC Zero published for 3.2.0, 2f34b762; the contract tests check it.
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)/contracts/verifier"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone -q https://github.com/NethermindEth/stellar-risc0-verifier "$work"
cd "$work"
git checkout -q e8ff6ea
cp "$here/parameters.json" contracts/groth16-verifier/parameters.json
# ZK contracts must not be built with soroban-sdk 25.0.0 to 25.2.x.
cargo update -q -p soroban-sdk --precise 25.3.2
stellar contract build --package groth16-verifier --out-dir "$work/out"
cp "$work/out/groth16_verifier.wasm" "$here/groth16_verifier.wasm"
shasum -a 256 "$here/groth16_verifier.wasm"
