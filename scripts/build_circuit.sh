#!/usr/bin/env bash
#
# Astraea — compile the clearing circuit and run a (demo) Groth16 trusted setup.
# Idempotent: re-running skips the expensive Powers-of-Tau phase if it already exists.
#
# NOTE: the Powers-of-Tau here uses scripted entropy for reproducibility. A production
# deployment MUST use a real multi-party ceremony — see README "Trusted setup".
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export PATH="$ROOT/.bin:$PATH"

CIRCUIT=auction_clear
BUILD="$ROOT/build"
LIB="$ROOT/node_modules/circomlib/circuits"
POT_POWER=14
SNARKJS="npx --prefix $ROOT snarkjs"

mkdir -p "$BUILD"

echo "==> [1/5] Compiling circuit"
circom "circuits/$CIRCUIT.circom" --r1cs --wasm --sym -o "$BUILD" -l "$LIB"
$SNARKJS r1cs info "$BUILD/$CIRCUIT.r1cs"

if [ ! -f "$BUILD/pot${POT_POWER}_final.ptau" ]; then
  echo "==> [2/5] Powers of Tau (phase 1, power $POT_POWER)"
  $SNARKJS powersoftau new bn128 "$POT_POWER" "$BUILD/pot_0000.ptau" -v
  $SNARKJS powersoftau contribute "$BUILD/pot_0000.ptau" "$BUILD/pot_0001.ptau" \
    --name="astraea-demo-1" -v -e="astraea phase1 entropy $(date +%s%N)"
  echo "==> [3/5] Preparing phase 2"
  $SNARKJS powersoftau prepare phase2 "$BUILD/pot_0001.ptau" "$BUILD/pot${POT_POWER}_final.ptau" -v
  rm -f "$BUILD/pot_0000.ptau" "$BUILD/pot_0001.ptau"
else
  echo "==> [2-3/5] Reusing existing $BUILD/pot${POT_POWER}_final.ptau"
fi

echo "==> [4/5] Groth16 setup (phase 2, circuit-specific)"
$SNARKJS groth16 setup "$BUILD/$CIRCUIT.r1cs" "$BUILD/pot${POT_POWER}_final.ptau" "$BUILD/${CIRCUIT}_0000.zkey"
$SNARKJS zkey contribute "$BUILD/${CIRCUIT}_0000.zkey" "$BUILD/${CIRCUIT}_final.zkey" \
  --name="astraea-phase2-1" -v -e="astraea phase2 entropy $(date +%s%N)"
rm -f "$BUILD/${CIRCUIT}_0000.zkey"

echo "==> [5/5] Exporting verification key"
$SNARKJS zkey export verificationkey "$BUILD/${CIRCUIT}_final.zkey" "$BUILD/verification_key.json"

echo ""
echo "Build complete:"
echo "  R1CS      : build/$CIRCUIT.r1cs"
echo "  WASM      : build/${CIRCUIT}_js/$CIRCUIT.wasm"
echo "  proving   : build/${CIRCUIT}_final.zkey"
echo "  verifying : build/verification_key.json"
