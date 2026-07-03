# Astraea

**Sealed bids. One fair price. Proven on Stellar.**

Astraea is a sealed-bid, uniform-price **call auction** whose clearing is settled on
Stellar only after a **zero-knowledge proof** establishes that the price and every
bidder's allocation are the *unique, correct, rule-abiding* outcome of the sealed
orders. The Soroban contract verifies a Groth16 proof **natively over BN254** and
moves escrowed funds only if that proof checks out. Losing bids are never revealed.

> Built for the *Stellar Hacks: Real-World ZK* track. The ZK is load-bearing — remove
> it and the contract cannot tell a fair clearing from a manipulated one. It runs
> **live on Stellar mainnet today** — a real auction was cleared and settled under a
> zero-knowledge proof on the public network (mainnet + testnet tx hashes below).

---

## The problem

Auctions decide who gets scarce things and at what price: tokenized treasuries and
other RWAs at primary issuance, NFT drops, liquidations, batch DEX fills, spectrum,
carbon credits. On a transparent ledger they leak in two directions:

- **Front-running / MEV.** If bids are visible in the mempool or order book, searchers
  and the operator can snipe, ladder, or bid just-above to extract value. "Just put the
  orders on-chain" makes manipulation *easier*, not harder.
- **Trust-me allocations.** If bids are hidden off-chain, you have to *trust* the
  operator that the published clearing price and the winners are honest. Nothing stops
  a corrupt auctioneer from inserting a bid, shading the price, or favouring an insider.

You normally get to pick one: *private but trust-me*, or *verifiable but front-runnable*.

## What Astraea does

Astraea gives you **both** — private **and** verifiable:

1. **Seal.** Each bidder posts a Poseidon commitment `H(price, quantity, blinding, bidder)`
   on-chain and escrows collateral. Nobody — not even the auctioneer — sees the orders.
2. **Clear.** After the window closes, the orders are opened *off-chain* and the single
   uniform clearing price `p*` is computed (every winner pays the same `p*`).
3. **Prove.** A Groth16 circuit proves, in zero knowledge, that `p*` and the per-bidder
   fills are the correct clearing of *exactly those commitments* at the stated supply and
   reserve — without revealing any losing bid.
4. **Settle.** The Soroban contract **verifies the proof on-chain** and releases the asset
   to winners at `p*`, pays the seller, and refunds the rest. Losing bids stay sealed forever.

The auctioneer is reduced to a *prover*. They cannot lie about the price, cannot
misallocate, cannot insert or drop a bid, and cannot front-run — because every one of
those actions makes the proof fail to verify.

---

## Why the ZK is load-bearing (not decorative)

The proof is the *only* thing standing between escrowed funds and a dishonest clearing.
The circuit ([circuits/auction_clear.circom](circuits/auction_clear.circom)) enforces:

| Guarantee | How it is enforced in-circuit |
| --- | --- |
| **Bids are real & unchanged** | Re-derives `Poseidon(price,qty,blinding,bidder)` and checks it equals each on-chain commitment. |
| **Price is the true clearing** | With `D(p)` = total quantity bid at price ≥ `p`: proves `D(p*) ≥ supply` **and** `D(p*+1) < supply`. These two inequalities pin `p*` *uniquely* — no sorting needed. |
| **Reserve respected** | Proves `p* ≥ reserve`. |
| **Allocation is exact & fair** | Above-price bids fill fully; the marginal (at-`p*`) bids share the residual `supply − D(p*+1)` by a public, deterministic index priority; proves the residual is exhausted (`Σ fills = supply`). |
| **No over/under-issuance** | `totalCleared` is a public output equal to the sum of fills. |

A cheating auctioneer who inflates the price fails `D(p*) ≥ supply`; who deflates it fails
`D(p*+1) < supply`; who edits a bid fails the commitment opening; who clears below reserve
fails `p* ≥ reserve`; who stuffs a phantom shill bid to move the price fails the opening
(the fake bid has no matching on-chain commitment). All five are demonstrated as
**unprovable** in [scripts/cheat_tests.js](scripts/cheat_tests.js) (6/6 adversarial cases,
including the honest baseline) and rejected on-chain in the contract tests.

Two layers make this airtight: (1) **circuit soundness** — for a fixed
`(commitments, supply, reserve)` a valid proof exists *only* for the unique correct `p*`
and the canonical fills (`D` is monotonic, so `D(p*) ≥ supply > D(p*+1)` has one solution,
and the residual allocation is fully constrained, not hinted); (2) **contract binding** —
the contract feeds its *own* on-chain commitments/supply/reserve as the public inputs, so a
prover cannot substitute an easier problem. Neither layer is enough alone; together they
leave no room to cheat.

The headline trick: **uniform-price clearing is proven with demand inequalities, so the
circuit never sorts bids in-ZK** — keeping it at ~4k constraints and sub-2s proving while
remaining fully sound.

### What makes Astraea different

Most real-world-ZK designs prove a *statement about state*: a membership proof (privacy
pools/mixers), a balance attestation (proof-of-reserves/solvency), or an identity predicate
(KYC/age). Astraea proves an **economic mechanism** — the unique, fair *outcome* of a
multi-party uniform-price auction — which is a strictly harder ZK task than proving a single
hash preimage or inequality.

- **It proves a computation, not a fact.** The circuit re-derives the clearing price and
  every allocation and shows they are the *only* rule-abiding result — not just that some
  number is in a set or above a threshold.
- **It moves the money.** Verification is wired to real escrow, payout, and refunds on
  testnet. Recording a "verified match" without settling assets is not enough here; the
  proof gates an actual asset transfer at `p*`.
- **No trusted operator or off-chain matcher.** Settlement is permissionless — anyone can
  submit the clearing, and only the correct one verifies. There is no privileged sequencer
  or matching engine to trust.
- **Fairness is public and provable.** The uniform price and the marginal tie-break are
  verifiable by anyone, so "the auctioneer favoured an insider" becomes cryptographically
  impossible rather than a matter of trust.
- **A self-written verifier, not a vendored one.** The on-chain BN254 Groth16 verifier in
  [contracts/astraea/src/verifier.rs](contracts/astraea/src/verifier.rs) is hand-written
  against `env.crypto().bn254()` — Astraea owns its entire trust base rather than inlining a
  third-party UltraHonk verifier crate.
- **Grounded in how markets actually clear.** Uniform-price ("single-price") auctions are not
  exotic: the U.S. Treasury has sold *every* marketable security this way — one clearing price
  all winners pay — since 1998, and tokenized-treasury / RWA issuers need exactly this to run
  primary sales on-chain. Astraea makes that real mechanism provably fair, not a toy predicate.

## How it touches Stellar

Stellar's Soroban runtime ships **native BN254 host functions** (alongside BLS12-381),
making on-chain Groth16 verification cheap. Astraea uses them directly:

- The contract reconstructs the public-signal vector from **its own** stored commitments,
  supply, and reserve, then calls `env.crypto().bn254()` to compute
  `vk_x = IC₀ + Σ publicᵢ·ICᵢ₊₁` and check
  `e(−A,B)·e(α,β)·e(vk_x,γ)·e(C,δ) == 1` — the Groth16 equation — in a single
  `pairing_check`. See [contracts/astraea/src/verifier.rs](contracts/astraea/src/verifier.rs).
- Because the public inputs are rebuilt from on-chain state, a prover **cannot** swap in
  different commitments or a different supply/reserve: the proof is bound to the real auction.
- Settlement, escrow, and refunds are ordinary Soroban token transfers gated behind that check.

**It's cheap.** On-chain — measured on both **mainnet** and testnet — a full proof
verification (`verify_clearing`) charged **32,626 stroops (~0.0033 XLM)**, and the complete
proof-gated `settle` — verification plus escrow payout and refunds — charged **34,524 stroops
(~0.0035 XLM)**. The BN254 pairing check dominates, and it is still fractions of a US cent
per auction.

### Live on Stellar **mainnet**

Astraea is deployed on **Stellar mainnet**, where a full sealed-bid auction was created,
sealed, closed, **settled under a real Groth16 proof**, and claimed — the same
`e(−A,B)·e(α,β)·e(vk_x,γ)·e(C,δ) == 1` pairing check, run on the public network by our
hand-written verifier. The full cheat-proof gate is live there too: on mainnet the honest
proof verifies **true**, and a **falsified clearing price is rejected (false)** by the
on-chain verifier — not a demo rail, the public network. Contract
[`CBSPVOYR…6YTJVIPK`](https://stellar.expert/explorer/public/contract/CBSPVOYRS6Y4KLVQ2DOLAI3MBMYSMAQ5TURYMH77GAXY2N7F6YTJVIPK):

| Step | What it proves | Tx |
| --- | --- | --- |
| Deploy | contract is live on mainnet | [`b553e06a`](https://stellar.expert/explorer/public/tx/b553e06af9cd1c83c9e81ed479c17e650bc47d731f9cbd81c16a4a79694c4d33) |
| Initialize | verifying key stored on-chain | [`092535af`](https://stellar.expert/explorer/public/tx/092535afcfcc7a401f8679188a50728537f1ac7e242bcfa85a3ab70c181c6382) |
| `verify_clearing` (honest) → **true** | native BN254 proof verified on mainnet | [`bdc0f58c`](https://stellar.expert/explorer/public/tx/bdc0f58c778ead42f3e2409d86d9cc4e8a71f8b3d6bddb94cc3b88362769c010) |
| `verify_clearing` (tampered price) → **false** | verifier rejects a falsified clearing on mainnet | [`37c38fac`](https://stellar.expert/explorer/public/tx/37c38facb5f876f5b9f30fc0cd5e8c04084d97de663116f55677e759a11ee96e) |
| `create_auction` | seller escrows supply | [`1edea944`](https://stellar.expert/explorer/public/tx/1edea944e3ef97e939fcffbc82f17043009bd200ebbbca6cac60ad52c79afd35) |
| `commit_bid` × 6 | sealed bids + collateral | [`b1645fe4`](https://stellar.expert/explorer/public/tx/b1645fe4df7df4fbf1fcaf1c8269b26366e3ee9afa043986c40596d4ca0c1c3d) … |
| `close` | bidding window ends | [`7072e9e1`](https://stellar.expert/explorer/public/tx/7072e9e1e11b5c2dc9be16c33b5ef229bd231348cf7ce7de03af9b1c489317d7) |
| **`settle` (proof-gated)** | **ZK proof verified on mainnet → clearing recorded, funds moved** | [`3c025bf2`](https://stellar.expert/explorer/public/tx/3c025bf2091fc939c8b5cb939e854d4972bc55bd6a10bbe3f46b5873085cbf73) |
| `claim` × 6 | winners paid, losers refunded | [`11f93834`](https://stellar.expert/explorer/public/tx/11f93834d2babe43cd7dea7f243d86e0c5c025cefac1d82e788851d5a7656894) … |

The proof-gated `settle` charged **34,524 stroops (~0.0035 XLM)** on mainnet. Full
machine-readable record: [deployments/mainnet.json](deployments/mainnet.json).

### Live on Stellar testnet

A full auction was created, sealed, closed, **settled under a real proof**, and claimed —
all on testnet. Contract
[`CCLMOKDV…LXHKMQGZ`](https://stellar.expert/explorer/testnet/contract/CCLMOKDVD32QNKRXVHWLQKY7DB7O2H6ZBRZT642TMQMGIJDYLXHKMQGZ):

| Step | What it proves | Tx |
| --- | --- | --- |
| Deploy | contract is live | [`d440150c`](https://stellar.expert/explorer/testnet/tx/d440150ce2cf0173e0a152b7a425d03c983f5d5eb5c0e5d9bb221855ff6cc48e) |
| Initialize | verifying key stored on-chain | [`dd7f7f7f`](https://stellar.expert/explorer/testnet/tx/dd7f7f2bacecae1ef58c121336ebc881453dc3af9a5bcd01f733d87824bd7e93) |
| `verify_clearing` (honest) → **true** | native BN254 proof verification on-chain | [`297ebf95`](https://stellar.expert/explorer/testnet/tx/297ebf95ff1736ac069843c03e4e0085f616a306f6d8e1d0725f0dd12b691508) |
| `verify_clearing` (tampered price) → **false** | verifier rejects a falsified clearing | [`3b687a50`](https://stellar.expert/explorer/testnet/tx/3b687a50c069f44073e422aaf1243a7a3d259603b0113ff385fe19c787a7a120) |
| `create_auction` | seller escrows supply | [`9836eec3`](https://stellar.expert/explorer/testnet/tx/9836eec3433afd48cb5312cd13cb14afb311b1ca357770142b53e9092f4d899c) |
| `commit_bid` × 6 | sealed bids + collateral | [`067e12a1`](https://stellar.expert/explorer/testnet/tx/067e12a1a0857403f3711135a7a72b3fa74fd6467da95517222274e8bf6d1d22) … |
| `close` | bidding window ends | [`077199cb`](https://stellar.expert/explorer/testnet/tx/077199cb3d506bf210a94b51c8bb8c40f6d00663c31829a325012e92ef2ba2f5) |
| **`settle` (proof-gated)** | **ZK proof verified → clearing recorded** | [`31edb7f7`](https://stellar.expert/explorer/testnet/tx/31edb7f76886d009f97b800bbf3614364b3d1072fb4391af866edb289939c8f5) |
| `claim` × 6 | winners paid, losers refunded | [`cb0c7d45`](https://stellar.expert/explorer/testnet/tx/cb0c7d45025f355dad2e16ca586133cab954f37d13067c03045cd903269f6eba) … |

The full machine-readable record (all 19 tx hashes) is in
[deployments/testnet.json](deployments/testnet.json). Reproduce it with
[scripts/demo_testnet.sh](scripts/demo_testnet.sh).

---

## Architecture

```mermaid
flowchart TD
    subgraph offchain["Off-chain (private)"]
        B["Bidders<br/>price, qty, blinding"] -->|Poseidon commitment| C[commit]
        S["Auctioneer / anyone"] -->|open orders| SOLVE["solve uniform price p*"]
        SOLVE --> PROVE["Groth16 prover<br/>(snarkjs, BN254)"]
    end
    subgraph chain["Soroban contract (Stellar)"]
        C --> ST[(sealed commitments<br/>+ escrow)]
        PROVE -->|proof + public signals| SETTLE
        ST --> SETTLE["settle()"]
        SETTLE -->|env.crypto().bn254()<br/>pairing_check| VERIFY{proof valid?}
        VERIFY -->|yes| PAYOUT["asset to winners at p*<br/>seller paid · losers refunded"]
        VERIFY -->|no| REVERT["revert: InvalidProof"]
    end
```

## Repository layout

```
circuits/auction_clear.circom     the clearing circuit (Poseidon openings, demand
                                  inequalities, exact marginal allocation)
scripts/
  build_circuit.sh                compile + Powers of Tau + Groth16 setup + export VK
  auction.js                      commitment + off-chain uniform-price solver + input builder
  demo.js                         end-to-end: solve -> prove -> verify a sample auction
  cheat_tests.js                  adversarial suite: 5 ways to cheat, all unprovable
  export_verifier.js              snarkjs VK/proof -> Soroban BN254 byte format + Rust fixture
  demo_testnet.sh                 reproduce the full live on-chain settlement
contracts/astraea/                Soroban contract (Rust / soroban-sdk 26)
  src/verifier.rs                 native BN254 Groth16 verifier
  src/lib.rs                      auction lifecycle, escrow, proof-gated settlement, claims
  src/verifier_test.rs            on-chain verifier vs the real snarkjs proof
  src/auction_test.rs             full lifecycle settled under the real proof, balances asserted
frontend/                         interactive web demo: in-browser proving + live on-chain verify
  src/auction.js                  browser port of the commitment + clearing solver
  src/stellar.js                  encodes the proof and simulates verify_clearing on testnet
  src/main.js                     the seal -> clear -> prove -> verify UI
deployments/testnet.json          live contract id + every transaction hash
```

## Quickstart

```bash
# 0. prerequisites: Node 18+, Rust + stellar-cli, circom 2.x
npm install

# 1. compile the circuit, run the trusted setup, export the verifying key
npm run build:circuit

# 2. solve + prove + verify a sample auction off-chain
npm run demo

# 3. confirm that cheating is impossible (5 adversarial cases stay unprovable)
npm run test:cheat

# 4. export the proof/VK into Soroban byte format + Rust test fixture
npm run export

# 5. run the on-chain verifier + full settlement tests (real proof, native BN254)
cd contracts/astraea && cargo test

# 6. (optional) replay the whole thing live on testnet
stellar keys generate astraea --network testnet --fund
scripts/demo_testnet.sh
```

### Web demo (in-browser proving + live on-chain verification)

```bash
cd frontend
npm install
npm run dev          # open the printed localhost URL
```

The page lets you edit the sealed bids, computes Poseidon commitments and the
uniform clearing in the browser, generates a **Groth16 proof client-side**, then
submits it to the **live testnet contract's `verify_clearing`** over RPC — no
wallet required (read-only simulation). An audit button re-submits a falsified
price and shows the chain reject it. The proving key is bundled, so it works on a
fresh clone; re-run `npm run copy:artifacts` only if you rebuild the circuit.

## Security & trust model

- **Soundness.** A valid proof exists only for the unique correct clearing of the committed
  orders. The contract binds the proof to on-chain commitments/supply/reserve, so a prover
  cannot substitute a different problem.
- **Privacy.** Only commitments and final fills are public. Losing bids (and the exact
  prices/quantities of winners beyond their fill) are never revealed on-chain.
- **Bid authenticity.** Each sealed bid is posted through `commit_bid`, which calls Soroban
  `require_auth` — so a bidder cryptographically authorizes their *own* commitment on-chain,
  and the circuit opens exactly those stored commitments. The auctioneer cannot fabricate,
  sign, or substitute a bid on someone's behalf; a phantom bid with no matching authorized
  commitment fails the opening (adversarial case 6).
- **Liveness / censorship.** Anyone can settle — `settle` is permissionless because only the
  correct clearing verifies. A stuck auctioneer cannot hold funds hostage.
- **Collateral & anti-renege.** Bidders escrow collateral; a winner's payment is drawn from
  it at settlement, so winners cannot walk away from a clearing they're bound to.
- **Tie-break fairness.** Marginal bids at exactly `p*` are filled by a public, deterministic
  slot/commit-order priority — verifiable by anyone, favouring earlier commitment.

## Honest limitations & roadmap

This is a hackathon build; what is real vs. simplified is stated plainly:

- **Trusted setup.** [scripts/build_circuit.sh](scripts/build_circuit.sh) runs a *scripted*
  Powers-of-Tau + Groth16 setup for reproducibility. Production needs a real multi-party
  ceremony (or a transparent system such as PLONK/Halo2) — the verifier and contract are
  unchanged by that swap.
- **Cohort size.** The circuit is compiled for `N = 8` bid slots; empty slots are padded with
  a canonical `Poseidon(0,0,0,0)` commitment. Larger cohorts are a parameter/aggregation
  change, not a redesign.
- **Subscription regime.** The circuit proves the **oversubscribed** clearing (demand ≥ supply),
  the economically interesting case. The undersubscribed branch (everyone ≥ reserve wins at
  reserve) is a documented extension.
- **Live-demo tokens.** The testnet run uses the native XLM SAC for both the sold asset and the
  quote token, and one signer for seller + bidders, to avoid token-issuance friction. The
  contract treats them as independent; [src/auction_test.rs](contracts/astraea/src/auction_test.rs)
  exercises **distinct** asset/quote tokens with separate accounts and asserts every balance.
- **Roadmap.** Per-bidder collateral-sufficiency proven in-circuit; encrypted bid mempool;
  recursive aggregation for large cohorts; multi-asset baskets; a real KZG/PoT ceremony.

## License

MIT.
