# Security model — Astraea

Astraea settles a sealed-bid, uniform-price auction on Stellar only after a Groth16
proof establishes that the clearing price and every allocation are the *unique, correct,
rule-abiding* outcome of the sealed orders. This document states the threat model, what
the proof does and does not guarantee, the adversarial tests that back those claims, and
the residual risks. It is a hackathon research build: **testnet only, not audited, no real
funds.**

## Trust model

The auctioneer (or anyone) acts only as a **prover**. They are *not* trusted for
correctness. The soundness of the auction rests on two independent layers, and defeating
the system requires breaking **both**:

1. **Circuit soundness.** For a fixed `(commitments, supply, reserve)`, a satisfying witness
   — and therefore a valid proof — exists *only* for the unique correct clearing price `p*`
   and the canonical fills.
2. **Contract binding.** The Soroban contract rebuilds the public-signal vector from **its
   own** on-chain commitments, supply, and reserve before verifying. A prover cannot swap in
   an easier problem, different bids, or a different supply/reserve.

Neither layer is sufficient alone; together they leave no room to cheat.

## What an attacker cannot do

| Attack | Why it fails | Enforced by |
| --- | --- | --- |
| Inflate the clearing price | Fails `D(p*) ≥ supply` | circuit |
| Deflate the clearing price | Fails `D(p*+1) < supply` | circuit |
| Edit / re-open a committed bid | Fails the Poseidon commitment opening | circuit |
| Clear below the reserve | Fails `p* ≥ reserve` | circuit |
| Stuff a phantom / shill bid | No matching authorized on-chain commitment → opening fails | circuit + contract |
| Forge or substitute a bidder's order | `commit_bid` requires `require_auth`; only the bidder can author their commitment | contract |
| Over- or under-issue the asset | `totalCleared = Σ fills` is a public output checked against supply | circuit + contract |
| Substitute a different auction's data | Public inputs are rebuilt from on-chain state, not supplied by the prover | contract |
| Favour an insider at the margin | Marginal fills follow a public, deterministic index priority anyone can recompute | circuit |
| Settle without a valid proof | `settle` calls `env.crypto().bn254()` `pairing_check`; an invalid proof reverts with `InvalidProof` | contract |

## Adversarial test suite

`scripts/cheat_tests.js` runs the honest baseline plus **five** distinct cheating attempts
and asserts each is **unprovable** (witness generation or verification fails) — 6/6:

1. Honest clearing verifies (baseline).
2. Inflated clearing price → unprovable.
3. Deflated clearing price → unprovable.
4. Tampered commitment (edited bid) → unprovable.
5. Sub-reserve clearing → unprovable.
6. Phantom bid-stuffing (shill bid in a pad slot) → unprovable.

The on-chain analogue is exercised in `contracts/astraea/src/auction_test.rs` and
`src/verifier_test.rs`: a real snarkjs proof verifies on-chain and settles balances, while a
tampered clearing price is rejected. A live testnet `verify_clearing` returns **true** for
the honest proof and **false** for a falsified price (transaction hashes in
`deployments/testnet.json`).

## Privacy guarantees

- Only commitments and final fills are published. **Losing bids are never revealed** — not
  their prices, quantities, or bidders.
- Winners reveal only their fill quantity, never the residual of their sealed order beyond
  what clears.

## Residual risks & honest limitations

- **Trusted setup.** `scripts/build_circuit.sh` runs a scripted Powers-of-Tau + Groth16 setup
  for reproducibility. Production requires a real multi-party ceremony (or a transparent proof
  system such as PLONK/Halo2). The verifier and contract are unchanged by that swap.
- **Oversubscribed regime.** The circuit proves the oversubscribed clearing (demand ≥ supply).
  The undersubscribed branch (all bids ≥ reserve win at reserve) is a documented extension, not
  an in-circuit path today.
- **Cohort size.** The circuit is compiled for `N = 8` bid slots; empty slots use a canonical
  `Poseidon(0,0,0,0)` pad. Larger cohorts are a parameter / recursive-aggregation change.
- **Collateral sufficiency.** Winner payment is drawn from escrowed collateral at settlement;
  per-bidder collateral-sufficiency is enforced by the contract, not yet proven in-circuit.
- **Off-chain solve.** The clearing is computed off-chain and *proven*; the prover sees the
  opened bids. The proof — not the prover — is the source of truth, and losing bids are never
  published, but the prover is not itself blind (an encrypted-mempool / MPC solve is roadmap).
- **Verifying key trust.** The contract stores the VK at `initialize`. Verifiers should confirm
  the on-chain VK matches the published circuit artifacts.

## Responsible disclosure

This is a testnet research project with no real funds at risk. If you find a soundness or
privacy issue in the circuit or contract, please open an issue describing the broken
guarantee and a reproduction.
