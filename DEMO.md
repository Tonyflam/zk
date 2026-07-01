# Astraea — Demo Video Script (2–3 min)

**Tagline:** *Sealed bids. One fair price. Proven on Stellar.*

Target length **2:40**. Record at 1080p. Two surfaces only: a terminal and the
web app at `http://localhost:5173`. Keep the contract open in a browser tab on
[stellar.expert](https://stellar.expert/explorer/testnet/contract/CCLMOKDVD32QNKRXVHWLQKY7DB7O2H6ZBRZT642TMQMGIJDYLXHKMQGZ).

Pre-roll setup (off camera):
```bash
npm install && npm run build:circuit      # once; produces the proving key
cd frontend && npm install && npm run dev  # leave running on :5173
```

Warm up the prover once before recording (the first in-browser proof is slower);
record the second run, which lands around 3–6 s.

---

## 0:00 – 0:18 — The problem (talking head or title card)

> "Every sealed-bid auction asks you to trust the auctioneer. Did they really
> clear at the fair price? Did they front-run the bids only they could see?
> Today that trust is a leap of faith. Astraea removes it — sealed bids, one
> uniform clearing price, and a **zero-knowledge proof** that the clearing is
> correct, verified on **Stellar**."

On screen: the app header + the four-tile metrics strip
(**~4,035 constraints · in-browser proving · self-written BN254 verifier ·
~0.0033 XLM / verify**). Those four tiles are the whole pitch in one glance.

## 0:18 – 0:45 — Why this is hard (the edge)

> "Here's the hard part most projects skip. We don't prove a static fact — we
> prove an **economic mechanism**. And we do it **without sorting a single bid
> inside the circuit**. The clearing price is pinned by just two inequalities on
> the demand curve: demand at the price meets supply, and demand one cent higher
> does not. That's cheap enough to prove in a browser and verify on-chain."

On screen: you'll reveal the live demand-curve chart in the next beat — tee it up
here. Say *uniform-price* and *zero-knowledge* clearly — those are the
differentiators.

## 0:45 – 1:20 — Live: seal & clear (the core visual)

Open `http://localhost:5173`. Narrate as you click:

1. **Seal (Step 2):** "Six bidders submit sealed bids. Each is hashed to a
   Poseidon commitment — that's all that goes on-chain. Prices stay private."
   Click **🔒 Seal bids**; point at the lock icons.
2. **Clear (Step 3):** Click **⚖ Close & clear**. "One uniform price — 97.
   Winners pay 97, Carol is rationed at the margin, sub-reserve and losing bids
   stay sealed forever."
3. **The demand curve** (this is the moment): "And here's exactly what the proof
   will attest." Point at the chart. "The blue staircase is demand. The gold line
   is supply. At the clearing price, demand is **1500 — above supply**, the green
   dot. One cent higher, demand is **700 — below supply**, the red dot. Those two
   facts alone pin the price — and they're precisely what the circuit certifies.
   No bid is ever revealed or sorted." Point at the two green inequality pills:
   **D(97) = 1500 ≥ 1000** and **D(98) = 700 < 1000**.

## 1:20 – 1:45 — Prove & verify (real, in-browser, on-chain)

1. **Prove (Step 4):** Click **🧮 Generate Groth16 proof**. "The proof runs
   right here in the browser." When the receipt lands, point at it: "A few
   seconds, ~4,035 constraints, and the proof is just **three curve points** —
   the same tiny size whether it clears six bids or six thousand."
2. **Verify (Step 5):** "It verifies locally… and the **same proof** goes to our
   live Soroban contract. `verify_clearing` returns **✓ PASS**." Then point at the
   *what Stellar actually runs* panel: "One BN254 pairing check. And this verifier
   is **hand-written — no vendored proof-system crate**. Measured cost:
   **32,626 stroops**, about a third of a cent. That's a live transaction, already
   on-chain." (Hover the *view verify_clearing tx* link.)

## 1:45 – 2:15 — The money shot: the chain rejects every lie

Under **Now try to cheat the chain**, click all four buttons in turn:

> "Now watch the auctioneer try to cheat. Keep the real proof, but lie about a
> public input. Overstate the price — **rejected**. Understate it — **rejected**.
> Over-issue supply — **rejected**. Swap in a different sealed bid —
> **rejected**. Every falsified clearing is mathematically unprovable. The
> auctioneer *cannot* cheat, and anyone can check."

On screen: the audit log stacks four green **✗ rejected on-chain** rows. Let them
all land.

## 2:15 – 2:40 — It actually settles funds (proof, not slideware)

Cut to the terminal:
```bash
npm run test:cheat     # 6/6: honest verifies, 5 cheats unprovable
cd contracts/astraea && cargo test   # 6/6: on-chain verifier + full settlement
```

> "This isn't a toy. The contract escrows the asset and bidders' collateral, and
> **only a valid proof can settle**. Our tests settle a real auction end-to-end
> with distinct accounts and tokens, checking every balance. And it's already
> live: we ran the full lifecycle on testnet — deploy, commit, prove, settle,
> claim."

On screen: flash `deployments/testnet.json` and the stellar.expert tab showing
the settle transaction.

## 2:40 – 2:50 — Close

> "Astraea: sealed bids, one fair price, proven on Stellar. Fair markets you
> don't have to trust — you can verify them. Thanks for watching."

On screen: title card + repo URL.

---

## Shot list / B-roll cheatsheet

| Beat | Capture |
| --- | --- |
| Problem | app header + metrics strip (4 tiles) |
| Why it's hard | demand curve teased |
| Seal → clear | web app `:5173`, steps 2–3 |
| **Demand curve** | Step 3 chart: green dot ≥ supply, red dot < supply, two pills |
| Prove | Step 4 proof receipt (time · constraints · 3 points) |
| Verify | Step 5 both ✓ PASS + *what Stellar runs* panel |
| Rejections | four attack buttons → four green ✗ rejected rows |
| Tests | terminal: `npm run test:cheat`, `cargo test` |
| Live on-chain | `deployments/testnet.json` + stellar.expert settle tx |

## One-liners you can drop in

- "We prove a computation — a market clearing — not just a static fact."
- "No bids are sorted in the circuit. The price is pinned by two inequalities."
- "The verifier is hand-written from scratch — no vendored proof-system crate."
- "Uniform price means everyone pays the same — no discriminatory squeeze."
- "Losing bids are never revealed — no information leakage to the next auction."
- "Settlement is permissionless: only the correct clearing verifies, so no one
  can hold the auction hostage."
- "Same BN254 the proof uses — Stellar verifies it natively, ~0.0033 XLM a check."
