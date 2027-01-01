#!/bin/sh
# Deploys the verifier and the bounty contract.
# Usage: scripts/deploy.sh <testnet|mainnet> <stellar identity>
# Build first: scripts/build-verifier.sh, then `stellar contract build` in contracts/.
set -eu
cd "$(dirname "$0")/.."
network="$1"
source="$2"
if [ "$network" = mainnet ]; then
  set -- --rpc-url "${RPC_URL:-https://mainnet.sorobanrpc.com}" \
    --network-passphrase "Public Global Stellar Network ; September 2015"
else
  set -- --network "$network"
fi
image_id="$(greenlight image-id)"
verifier="$(stellar contract deploy "$@" --source "$source" \
  --wasm contracts/verifier/groth16_verifier.wasm)"
bounty="$(stellar contract deploy "$@" --source "$source" \
  --wasm contracts/target/wasm32v1-none/release/greenlight_bounty.wasm \
  -- --verifier "$verifier" --image_id "$image_id")"
echo "verifier $verifier"
echo "bounty   $bounty"
echo "image    $image_id"
