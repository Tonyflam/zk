# Astraea — Sealed bids. One fair price. Proven on Stellar.

**Provably-fair sealed-bid auctions.** Bidders commit sealed bids, the auction clears at one uniform price, and a **zero-knowledge proof** certifies the clearing is honest — verified on-chain by a **hand-written Stellar/Soroban BN254 verifier**. No bid is ever revealed, and the auctioneer *cannot* cheat.

🎥 **Demo video**

https://youtu.be/pGhzPKyhwV4

🔗 **Code:** https://github.com/Tonyflam/astraea
⛓ **Live contract (Stellar MAINNET):** https://stellar.expert/explorer/public/contract/CBSPVOYRS6Y4KLVQ2DOLAI3MBMYSMAQ5TURYMH77GAXY2N7F6YTJVIPK
🧾 **Mainnet settlement tx (ZK proof verified on-chain):** https://stellar.expert/explorer/public/tx/3c025bf2091fc939c8b5cb939e854d4972bc55bd6a10bbe3f46b5873085cbf73

---

## The problem

Every sealed-bid auction asks you to **trust the auctioneer**. Did they really clear at the fair price? Did they front-run the bids only they could see? Did they insert a phantom bid to push the price up? Today that trust is a leap of faith — the bids are secret, so nobody outside can check the outcome.

Sealed-bid auctions run the world's most sensitive markets: **U.S. Treasury debt, spectrum licenses, carbon allowances, IPO book-building, NFT and token launches.** In every one, the party running the auction sees what nobody else does — and is trusted not to abuse it.

## What Astraea does

Astraea removes the trust. Named for the Greek goddess of justice — and for **Stellar** — it makes the fairness of a sealed-bid auction **mathematically verifiable**:

1. **Seal.** Each bidder submits a bid hashed to a **Poseidon commitment**. Only the commitment goes on-chain; prices and quantities stay private.
2. **Clear.** The auction settles at **one uniform clearing price** (everyone pays the same price — the format the U.S. Treasury switched to precisely because it's harder to game).
3. **Prove.** A **Groth16 zero-knowledge proof** attests that the published price is the correct uniform-clearing price for the sealed bids — *without revealing a single bid*.
4. **Verify.** A **Soroban smart contract** checks the proof on-chain in one BN254 pairing check. Anyone can verify. Nobody has to trust.

## Why this is hard — our edge

Most ZK hackathon projects prove a **static fact** ("I know a preimage," "this number is in a range"). Astraea proves an **economic mechanism**, and does it the hard way on purpose:

> **We prove uniform-price clearing without sorting a single bid inside the circuit.**

Sorting bids in a circuit is brutally expensive. Instead, we pin the clearing price with just **two monotone inequalities on the demand curve**:

```
Let D(p) = total quantity demanded at price ≥ p   (demand is monotone non-increasing)

The clearing price p*  is the UNIQUE price satisfying:

        D(p*)   ≥  supply        (enough demand to fill the supply)
        D(p*+1) <  supply        (one tick higher, not enough)
```

Those two facts alone uniquely pin the price — and they're **cheap** to prove. The whole statement compiles to **~4,035 R1CS constraints**, small enough to **prove in a browser in a few seconds** and verify on-chain for a fraction of a cent.

## What makes Astraea different

- **🖊 A self-written verifier, not a vendored one.** Our BN254 Groth16 verifier in `contracts/astraea/src/verifier.rs` is **written from scratch** on Soroban's native `env.crypto().bn254()` pairing primitives — we did not inline a third-party proof-system crate. We understand and own every line that touches the chain.
- **📈 Grounded in how markets actually clear.** We prove a real economic mechanism — uniform-price clearing — the same format the **U.S. Treasury** uses. This isn't a toy statement; it's the math of fair markets.
- **⚡ In-browser proving.** The prover runs entirely client-side with snarkjs. Bidders never ship secrets to a server. A full proof lands in **~3–6 seconds**.
- **🔒 The auctioneer literally cannot cheat.** Keep the real proof but lie about any public input — overstate the price, understate it, over-issue supply, or swap in a different sealed bid — and the on-chain verifier **rejects every one**. Falsified clearings are mathematically unprovable.
- **💸 It actually settles funds — on mainnet.** The contract escrows the asset and bidders' collateral, and **only a valid proof can settle**. We ran the full lifecycle — deploy → commit → prove → settle → claim — **on Stellar mainnet** (and testnet) with real accounts, tokens, and balance checks.
- **🪶 Constant-size proofs.** The proof is just **three curve points** — the same tiny size whether it clears six bids or six thousand.

## Live on Stellar MAINNET

Not slideware — a real sealed-bid auction was **cleared and settled under a Groth16 ZK proof on Stellar mainnet**, verified on-chain by our hand-written BN254 verifier. The full cheat-proof gate runs on the public network: an honest proof verifies **true**, and a **falsified clearing price is rejected (false)**.

| | |
| --- | --- |
| **Mainnet contract** | [`CBSPVOYR…6YTJVIPK`](https://stellar.expert/explorer/public/contract/CBSPVOYRS6Y4KLVQ2DOLAI3MBMYSMAQ5TURYMH77GAXY2N7F6YTJVIPK) |
| **Proof-gated `settle` (mainnet)** | [`3c025bf2…`](https://stellar.expert/explorer/public/tx/3c025bf2091fc939c8b5cb939e854d4972bc55bd6a10bbe3f46b5873085cbf73) — ZK proof verified on-chain → funds moved |
| **Cheat rejected (mainnet)** | honest `verify_clearing` → **true** ([`bdc0f58c…`](https://stellar.expert/explorer/public/tx/bdc0f58c778ead42f3e2409d86d9cc4e8a71f8b3d6bddb94cc3b88362769c010)) · tampered price → **false** ([`37c38fac…`](https://stellar.expert/explorer/public/tx/37c38facb5f876f5b9f30fc0cd5e8c04084d97de663116f55677e759a11ee96e)) |
| **`settle` cost** | **34,524 stroops (~0.0035 XLM)** — a fraction of a US cent |
| **Lifecycle on mainnet** | deploy · initialize · create · 6× commit · close · **settle (proof)** · 6× claim |
| **Also live on testnet** | [`CCLMOKDV…LXHKMQGZ`](https://stellar.expert/explorer/testnet/contract/CCLMOKDVD32QNKRXVHWLQKY7DB7O2H6ZBRZT642TMQMGIJDYLXHKMQGZ) (honest + tampered verify demos) |

Every claim is reproducible from the repo ([deployments/mainnet.json](https://github.com/Tonyflam/astraea/blob/main/deployments/mainnet.json)), and all transactions are on the public explorer.

## How it works (architecture)

```
Bidders ──▶ Poseidon commitments ──▶ on-chain (bids stay private)
                                          │
Auctioneer clears at uniform price p*     │
                                          ▼
        Circom circuit  ── proves ──▶  D(p*) ≥ supply  ∧  D(p*+1) < supply
        (~4,035 constraints)                    │
                                          Groth16 proof (3 curve points)
                                                 │
                                                 ▼
        Soroban contract  ── verify_clearing() ─▶  1 BN254 pairing check
        (hand-written verifier)                    │
                                                 ✓ PASS ─▶ settle escrowed funds
```

## Tech stack

- **Circuits:** Circom 2.x, Poseidon commitments, ~4,035 R1CS constraints
- **Proving system:** Groth16 over BN254 (snarkjs), constant-size proofs, in-browser prover
- **Smart contract:** Rust + `soroban-sdk` 26, native `env.crypto().bn254()` pairing, hand-written Groth16 verifier
- **Frontend:** Vite 6, client-side snarkjs proving, live RPC verification against the deployed contract
- **Network:** Stellar **Mainnet** + Testnet / Soroban

## Real-world use cases

- **Treasury & debt auctions** — provably-fair uniform-price clearing without revealing bids.
- **Token / NFT launches** — kill front-running and insider allocation; prove the launch was fair.
- **Spectrum, carbon, and commodity allocations** — auditable public-good auctions.
- **On-chain IPO / book-building** — sealed institutional bids with a verifiable clearing price.

## Try it yourself

```bash
git clone https://github.com/Tonyflam/astraea
cd astraea
npm install && npm run build:circuit        # builds the proving key
cd frontend && npm install && npm run dev    # open http://localhost:5173

# Verify the guarantees:
npm run test:cheat                            # honest proof verifies; 5 cheats are unprovable
cd contracts/astraea && cargo test            # on-chain verifier + full settlement
```

## What's next

- Support larger bid sets and batched commitments.
- A production token adapter (distinct asset + quote tokens) and multi-party accounts — the mainnet contract itself is already live.
- A permissionless auction factory so anyone can launch a verifiably-fair auction.

---

**Astraea — fair markets you don't have to trust. You can verify them.**
