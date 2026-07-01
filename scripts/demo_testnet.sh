#!/usr/bin/env bash
#
# Astraea — end-to-end LIVE settlement on Stellar testnet.
#
# Drives the full lifecycle of one sealed-bid uniform-price auction and settles it
# under a real Groth16 (BN254) proof that the Soroban contract verifies natively:
#
#   deploy -> initialize(VK) -> create_auction -> commit_bid x6
#          -> close -> settle(proof) -> claim x6
#
# The off-chain proof artifacts are produced by `npm run demo` + `npm run export`
# (build/soroban_verifier.json, build/soroban_proof.json). For a frictionless live
# demo this uses the native XLM Stellar Asset Contract as BOTH the sold asset and
# the quote/collateral token, and a single signer that plays seller + all bidders.
# In production these are distinct tokens (e.g. a tokenized T-bill and USDC) and
# every bidder is a separate account; the contract logic is identical.
#
# Prereqs: stellar-cli, jq, and a funded identity (default alias: astraea).
#   stellar keys generate astraea --network testnet --fund
#
# Usage:
#   scripts/demo_testnet.sh            # full run: deploy + settle a fresh auction
#   IDENTITY=alice NETWORK=testnet scripts/demo_testnet.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

NETWORK="${NETWORK:-testnet}"
IDENTITY="${IDENTITY:-astraea}"
WASM="contracts/astraea/target/wasm32v1-none/release/astraea.wasm"
VERIFIER_JSON="build/soroban_verifier.json"
PROOF_JSON="build/soroban_proof.json"

command -v stellar >/dev/null || { echo "stellar-cli not found on PATH"; exit 1; }
command -v jq >/dev/null || { echo "jq not found on PATH"; exit 1; }
[[ -f "$VERIFIER_JSON" && -f "$PROOF_JSON" ]] || {
  echo "Missing proof artifacts. Run:  npm run demo && npm run export"; exit 1; }

ADMIN="$(stellar keys address "$IDENTITY")"
NATIVE="$(stellar contract id asset --asset native --network "$NETWORK")"
echo "signer (seller + bidders): $ADMIN"
echo "native XLM SAC           : $NATIVE"

invoke() { stellar contract invoke --id "$CID" --source "$IDENTITY" --network "$NETWORK" "$@"; }

# ---------------------------------------------------------------- build + deploy
if [[ ! -f "$WASM" ]]; then
  echo "==> building contract wasm"
  ( cd contracts/astraea && stellar contract build >/dev/null )
fi

echo "==> deploying contract"
CID="$(stellar contract deploy --wasm "$WASM" --source "$IDENTITY" --network "$NETWORK")"
echo "contract: $CID"

# --------------------------------------------------------------------- initialize
echo "==> initialize (store verifying key on-chain)"
VK_ARG="$(jq -c '{alpha,beta,gamma,delta,ic}' "$VERIFIER_JSON")"
invoke -- initialize --admin "$ADMIN" --vk "$VK_ARG" >/dev/null
echo "    VK stored."

# ----------------------------------------------------- auction parameters (proof)
# Decode supply/reserve/clearing/fills/commitments from the proof's public signals
# so on-chain state matches exactly what was proven.
hex_to_dec() { printf '%d\n' "0x$(echo "$1" | tail -c 17)"; }   # low 8 bytes -> u64
SUPPLY=$(hex_to_dec "$(jq -r '.publicSignals[9]'  "$PROOF_JSON")")
RESERVE=$(hex_to_dec "$(jq -r '.publicSignals[10]' "$PROOF_JSON")")
CLEARING=$(hex_to_dec "$(jq -r '.publicSignals[11]' "$PROOF_JSON")")
TOTAL=$(hex_to_dec "$(jq -r '.publicSignals[8]'  "$PROOF_JSON")")
FILLS="[$(for i in 0 1 2 3 4 5 6 7; do printf '%s,' "$(hex_to_dec "$(jq -r ".publicSignals[$i]" "$PROOF_JSON")")"; done | sed 's/,$//')]"
mapfile -t COMMITS < <(jq -r '.publicSignals[12:18][]' "$PROOF_JSON")
COLLAT=(40000 30000 30000 5000 5000 5000)
echo "    supply=$SUPPLY reserve=$RESERVE clearing=$CLEARING total=$TOTAL fills=$FILLS"

# ------------------------------------------------------------------ create + bids
DEADLINE=$(( $(date +%s) + 120 ))
echo "==> create_auction (escrow $SUPPLY units), deadline=$DEADLINE"
ID="$(invoke -- create_auction --seller "$ADMIN" --asset "$NATIVE" --quote "$NATIVE" \
       --supply "$SUPPLY" --reserve "$RESERVE" --commit_deadline "$DEADLINE")"
echo "    auction id: $ID"

echo "==> commit 6 sealed bids"
for i in 0 1 2 3 4 5; do
  invoke -- commit_bid --id "$ID" --bidder "$ADMIN" \
    --commitment "${COMMITS[$i]}" --collateral "${COLLAT[$i]}" >/dev/null
  echo "    slot $i committed (collateral ${COLLAT[$i]})"
done

# -------------------------------------------------------------- wait out deadline
NOW=$(date +%s)
if (( NOW <= DEADLINE )); then
  WAIT=$(( DEADLINE - NOW + 3 ))
  echo "==> waiting ${WAIT}s for the commit window to close"
  sleep "$WAIT"
fi

# ----------------------------------------------------------------- close + settle
echo "==> close"
invoke -- close --id "$ID" >/dev/null

echo "==> settle under the ZK proof (native BN254 verification gates this call)"
PROOF_ARG="$(jq -c '{a,b,c}' "$PROOF_JSON")"
invoke -- settle --id "$ID" --clearing_price "$CLEARING" --fills "$FILLS" \
  --total_cleared "$TOTAL" --proof "$PROOF_ARG"
echo "    settled."

# ------------------------------------------------------------------------- claims
echo "==> claim all slots"
for i in 0 1 2 3 4 5; do
  invoke -- claim --id "$ID" --slot "$i" >/dev/null
  echo "    slot $i claimed"
done

echo
echo "Done. Auction $ID settled on $NETWORK under a verified ZK clearing proof."
echo "Contract: $CID"
