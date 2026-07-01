// Astraea — end-to-end demo: build a sealed-bid uniform-price auction, solve the
// canonical clearing, generate a Groth16 proof, and verify it.
//
//   node scripts/demo.js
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

// A tokenized-treasury primary issuance: seller offers 1000 units, reserve price 95.
// Prices are "cents on the dollar". Sealed bids:
const supply = 1000;
const reserve = 95;
const orders = [
  { name: "Alice", price: 99, quantity: 400, blinding: 111111, bidder: 1001 },
  { name: "Bob", price: 98, quantity: 300, blinding: 222222, bidder: 1002 },
  { name: "Carol", price: 97, quantity: 500, blinding: 333333, bidder: 1003 },
  { name: "Dave", price: 97, quantity: 300, blinding: 444444, bidder: 1004 },
  { name: "Erin", price: 96, quantity: 200, blinding: 555555, bidder: 1005 },
  { name: "Frank", price: 90, quantity: 100, blinding: 666666, bidder: 1006 }, // below reserve
];

function fmt(x) {
  return x.toString().padStart(6);
}

async function main() {
  for (const f of [WASM, ZKEY, VKEY]) {
    if (!fs.existsSync(f)) {
      console.error(`Missing ${path.relative(ROOT, f)} — run: npm run build:circuit`);
      process.exit(1);
    }
  }

  console.log("Astraea — sealed-bid uniform-price call auction\n");
  console.log(`  Asset offered (supply): ${supply} units`);
  console.log(`  Reserve price         : ${reserve}\n`);

  const sol = solveClearing(orders, supply, reserve);
  if (!sol.oversubscribed) {
    console.error("Auction is undersubscribed; this demo requires oversubscription.");
    process.exit(1);
  }

  console.log(`  >>> Uniform clearing price p* = ${sol.clearingPrice}  (every winner pays this)\n`);
  console.log("  Order      price   qty    fill   outcome");
  console.log("  ----------------------------------------------");
  sol.fills.forEach((fillRaw, i) => {
    const o = orders[i];
    const fill = Number(fillRaw);
    let outcome;
    if (fill === o.quantity && fill > 0) outcome = "FILLED";
    else if (fill > 0) outcome = `PARTIAL (rationed at margin)`;
    else if (o.price < reserve) outcome = "ineligible (< reserve, sealed)";
    else outcome = "lost (sealed)";
    console.log(`  ${o.name.padEnd(8)} ${fmt(o.price)} ${fmt(o.quantity)} ${fmt(fill)}   ${outcome}`);
  });
  console.log("  ----------------------------------------------");
  console.log(`  Total cleared: ${sol.totalCleared} / ${supply} units\n`);

  // Build proof input and the on-chain commitment set.
  const input = await buildInput(orders, supply, reserve, sol.clearingPrice, N);

  console.log("  On-chain sealed commitments (Poseidon):");
  input.commitments.forEach((c, i) => {
    const label = i < orders.length ? orders[i].name : "(pad)";
    console.log(`    [${i}] ${label.padEnd(8)} ${c}`);
  });
  console.log("");

  console.log("  Generating Groth16 proof ...");
  const t0 = Date.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, WASM, ZKEY);
  const dt = Date.now() - t0;

  const vKey = JSON.parse(fs.readFileSync(VKEY, "utf8"));
  const ok = await snarkjs.groth16.verify(vKey, publicSignals, proof);

  fs.writeFileSync(path.join(BUILD, "input.json"), JSON.stringify(input, null, 2));
  fs.writeFileSync(path.join(BUILD, "proof.json"), JSON.stringify(proof, null, 2));
  fs.writeFileSync(path.join(BUILD, "public.json"), JSON.stringify(publicSignals, null, 2));

  console.log(`  Proof generated in ${dt} ms; ${publicSignals.length} public signals.`);
  console.log(`  Verification: ${ok ? "PASS ✓ — clearing is provably correct & fair" : "FAIL ✗"}`);
  console.log(`  Artifacts written to build/{input,proof,public}.json`);

  if (!ok) process.exit(1);
  process.exit(0); // snarkjs worker threads keep the event loop alive otherwise
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
