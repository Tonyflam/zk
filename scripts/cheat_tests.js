// Astraea — adversarial tests. Demonstrates that the prover CANNOT produce a valid
// proof for a dishonest clearing. Each "cheat" makes witness generation fail (an
// in-circuit assertion is violated), so no proof can even be formed.
//
//   node scripts/cheat_tests.js
//
import * as snarkjs from "snarkjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { solveClearing, buildInput, commit, PAD } from "./auction.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = path.join(ROOT, "build");
const WASM = path.join(BUILD, "auction_clear_js", "auction_clear.wasm");
const ZKEY = path.join(BUILD, "auction_clear_final.zkey");
const VKEY = path.join(BUILD, "verification_key.json");
const N = 8;

const supply = 1000;
const reserve = 95;
const orders = [
  { price: 99, quantity: 400, blinding: 111111, bidder: 1001 }, // Alice
  { price: 98, quantity: 300, blinding: 222222, bidder: 1002 }, // Bob
  { price: 97, quantity: 500, blinding: 333333, bidder: 1003 }, // Carol
  { price: 97, quantity: 300, blinding: 444444, bidder: 1004 }, // Dave
  { price: 96, quantity: 200, blinding: 555555, bidder: 1005 }, // Erin
  { price: 90, quantity: 100, blinding: 666666, bidder: 1006 }, // Frank (< reserve)
];

async function attemptProof(input) {
  try {
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, WASM, ZKEY);
    const vk = JSON.parse(fs.readFileSync(VKEY, "utf8"));
    const verified = await snarkjs.groth16.verify(vk, publicSignals, proof);
    return { proved: true, verified };
  } catch (e) {
    return { proved: false, error: String(e.message || e).split("\n")[0] };
  }
}

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
  if (condition) {
    pass++;
    console.log(`  PASS  ${name}${detail ? "  — " + detail : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? "  — " + detail : ""}`);
  }
}

async function main() {
  for (const f of [WASM, ZKEY, VKEY]) {
    if (!fs.existsSync(f)) {
      console.error(`Missing ${path.relative(ROOT, f)} — run: npm run build:circuit`);
      process.exit(1);
    }
  }

  const sol = solveClearing(orders, supply, reserve);
  console.log("Astraea — adversarial / cheat-resistance suite");
  console.log(`Honest clearing price computed off-chain: p* = ${sol.clearingPrice}\n`);

  // 1) Honest clearing — must prove AND verify.
  {
    const input = await buildInput(orders, supply, reserve, sol.clearingPrice, N);
    const r = await attemptProof(input);
    check("honest clearing verifies", r.proved && r.verified);
  }

  // 2) Seller INFLATES the clearing price (overcharge winners) -> demand no longer covers
  //    supply, constraint D(p*) >= supply fails -> no witness, no proof.
  {
    const input = await buildInput(orders, supply, reserve, sol.clearingPrice + 1n, N);
    const r = await attemptProof(input);
    check("inflated price is unprovable", !r.proved, r.error || "(unexpectedly proved)");
  }

  // 3) Seller DEFLATES the clearing price (favour a friend with a cheaper fill) ->
  //    demand strictly above p* already exceeds supply, constraint D(p*+1) < supply fails.
  {
    const input = await buildInput(orders, supply, reserve, sol.clearingPrice - 1n, N);
    const r = await attemptProof(input);
    check("deflated price is unprovable", !r.proved, r.error || "(unexpectedly proved)");
  }

  // 4) Seller TAMPERS with the sealed order set (drops/edits a committed bid) ->
  //    commitment opening fails.
  {
    const input = await buildInput(orders, supply, reserve, sol.clearingPrice, N);
    input.commitments[2] = "123456789"; // forge Carol's commitment
    const r = await attemptProof(input);
    check("tampered commitment set is unprovable", !r.proved, r.error || "(unexpectedly proved)");
  }

  // 5) Clearing BELOW reserve is unprovable (p* >= reserve enforced).
  {
    const input = await buildInput(orders, supply, reserve, 94n, N);
    const r = await attemptProof(input);
    check("sub-reserve clearing is unprovable", !r.proved, r.error || "(unexpectedly proved)");
  }

  // 6) Seller STUFFS a phantom shill bid into an empty slot to inflate the price
  //    from 97 to 98 (overcharging the honest winners). Honest demand at 98 is only
  //    700 < 1000, so a phantom 98 x 500 would be needed to justify p* = 98 -- but the
  //    real on-chain slot is a pad, so the phantom has no matching commitment and its
  //    opening fails. Fabricated demand is unprovable.
  {
    const padC = await commit(PAD);
    const stuffed = [
      ...orders,
      { price: 98, quantity: 500, blinding: 777777, bidder: 6666 }, // phantom shill
    ];
    const input = await buildInput(stuffed, supply, reserve, 98n, N);
    input.commitments[6] = padC; // the chain actually holds a pad here, not the phantom
    const r = await attemptProof(input);
    check("phantom bid-stuffing is unprovable", !r.proved, r.error || "(unexpectedly proved)");
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
