import "./style.css";
import * as snarkjs from "snarkjs";
import { solveClearing, buildInput, commit, PAD } from "./auction.js";
import { verifyOnChain } from "./stellar.js";

const N = 8;
const RPC_URL = "https://soroban-testnet.stellar.org";
const BASE = import.meta.env.BASE_URL;
const WASM = `${BASE}auction_clear.wasm`;
const ZKEY = `${BASE}auction_clear_final.zkey`;
const VKEY = `${BASE}verification_key.json`;

// Live on Stellar MAINNET — a real auction cleared + settled under a ZK proof.
// (The interactive on-chain check below runs against testnet for a free, fast verify.)
const MAINNET_CONTRACT = "CBSPVOYRS6Y4KLVQ2DOLAI3MBMYSMAQ5TURYMH77GAXY2N7F6YTJVIPK";
const MAINNET_EXPLORER = `https://stellar.expert/explorer/public/contract/${MAINNET_CONTRACT}`;
const MAINNET_SETTLE_TX = "3c025bf2091fc939c8b5cb939e854d4972bc55bd6a10bbe3f46b5873085cbf73";
const MAINNET_TAMPER_TX = "37c38facb5f876f5b9f30fc0cd5e8c04084d97de663116f55677e759a11ee96e";

const SAMPLE = [
  { name: "Alice", price: 99, quantity: 400, blinding: 111111, bidder: 1001 },
  { name: "Bob", price: 98, quantity: 300, blinding: 222222, bidder: 1002 },
  { name: "Carol", price: 97, quantity: 500, blinding: 333333, bidder: 1003 },
  { name: "Dave", price: 97, quantity: 300, blinding: 444444, bidder: 1004 },
  { name: "Erin", price: 96, quantity: 200, blinding: 555555, bidder: 1005 },
  { name: "Frank", price: 90, quantity: 100, blinding: 666666, bidder: 1006 },
];

const state = {
  deployment: null,
  orders: structuredClone(SAMPLE),
  commitments: null,
  solution: null,
  proof: null,
  publicSignals: null,
};

const $ = (id) => document.getElementById(id);

// ---------- logging ----------
function log(msg, cls = "") {
  const el = $("log");
  const t = new Date().toLocaleTimeString();
  const line = document.createElement("div");
  line.innerHTML = `<span class="t">${t}</span>  <span class="${cls}">${msg}</span>`;
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}

function enableStep(id) {
  $(id).classList.remove("disabled");
}
function disableStep(id) {
  $(id).classList.add("disabled");
}

// ---------- deployment metadata ----------
async function loadDeployment() {
  try {
    const res = await fetch(`${BASE}testnet.json`);
    state.deployment = await res.json();
    const id = state.deployment.contractId;
    // Header badge features the live MAINNET deployment; the interactive on-chain
    // check below runs against testnet for a free, fast verification.
    $("contract-id").textContent = `${MAINNET_CONTRACT.slice(0, 6)}…${MAINNET_CONTRACT.slice(-4)}`;
    $("contract-badge").href = MAINNET_EXPLORER;
    log(`deployment loaded · mainnet ${MAINNET_CONTRACT} · testnet ${id}`, "info");
  } catch (e) {
    $("contract-id").textContent = "offline";
    log(`could not load deployment record: ${e.message}`, "err");
  }
}

// ---------- bid table ----------
function renderBids() {
  const tbody = $("bid-rows");
  tbody.innerHTML = "";
  state.orders.forEach((o, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input class="name" data-i="${i}" data-k="name" value="${o.name}" /></td>
      <td><input type="number" data-i="${i}" data-k="price" value="${o.price}" /></td>
      <td><input type="number" data-i="${i}" data-k="quantity" value="${o.quantity}" /></td>
      <td class="commit-col"><span class="commit" id="commit-${i}"></span></td>`;
    tbody.appendChild(tr);
  });
  tbody.querySelectorAll("input").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const i = +e.target.dataset.i;
      const k = e.target.dataset.k;
      state.orders[i][k] = k === "name" ? e.target.value : Number(e.target.value);
      resetFromBids();
    });
  });
}

// Invalidate downstream steps when bids change.
function resetFromBids() {
  state.commitments = null;
  state.solution = null;
  state.proof = null;
  state.publicSignals = null;
  state.orders.forEach((_, i) => {
    const c = $(`commit-${i}`);
    if (c) c.className = "commit";
  });
  $("clear-btn").disabled = true;
  $("clearing-result").classList.add("hidden");
  $("prove-btn").disabled = true;
  $("prove-status").innerHTML = "";
  $("signals-details").classList.add("hidden");
  setVerify("local-state", "—", "");
  setVerify("chain-state", "—", "");
  $("audit-row").classList.add("hidden");
  $("audit-log").innerHTML = "";
  $("chain-facts").classList.add("hidden");
  $("receipt").classList.add("hidden");
  $("receipt").innerHTML = "";
  disableStep("step-clear");
  disableStep("step-prove");
  disableStep("step-verify");
  setRail(1);
}

// ---------- step 2: seal ----------
async function sealBids() {
  $("seal-btn").disabled = true;
  log("sealing bids — computing Poseidon commitments…");
  state.commitments = [];
  for (let i = 0; i < state.orders.length; i++) {
    const c = await commit(state.orders[i]);
    state.commitments.push(c);
    const el = $(`commit-${i}`);
    el.textContent = `${c.slice(0, 14)}…${c.slice(-8)}`;
    el.title = c;
    el.classList.add("show", "sealed");
  }
  log(`${state.commitments.length} bids sealed; only these hashes go on-chain`, "ok");
  $("seal-btn").disabled = false;
  $("clear-btn").disabled = false;
  enableStep("step-clear");
  setRail(2);
}

// ---------- step 3: clear ----------
function clearAuction() {
  const supply = Number($("supply").value);
  const reserve = Number($("reserve").value);
  const sol = solveClearing(state.orders, supply, reserve);
  if (!sol.oversubscribed) {
    log("auction undersubscribed at this reserve — raise demand or lower reserve", "err");
    alert("Undersubscribed: total demand at/above the reserve is below supply. This demo proves the oversubscribed case.");
    return;
  }
  state.solution = { ...sol, supply, reserve };
  $("clearing-price").textContent = sol.clearingPrice.toString();

  const rows = $("fill-rows");
  rows.innerHTML = "";
  sol.fills.forEach((fillRaw, i) => {
    const o = state.orders[i];
    const fill = Number(fillRaw);
    let tag, label;
    if (fill === o.quantity && fill > 0) { tag = "filled"; label = "FILLED"; }
    else if (fill > 0) { tag = "partial"; label = "PARTIAL"; }
    else if (o.price < reserve) { tag = "inelig"; label = "&lt; reserve"; }
    else { tag = "lost"; label = "sealed · lost"; }
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${o.name}</td><td>${o.price}</td><td>${o.quantity}</td>
      <td>${fill}</td><td><span class="tag ${tag}">${label}</span></td>`;
    rows.appendChild(tr);
  });
  $("totals").innerHTML =
    `Total cleared: <strong>${sol.totalCleared}</strong> / ${supply} units · ` +
    `every winner pays <strong>${sol.clearingPrice}</strong> · losing bids stay sealed`;
  $("clearing-result").classList.remove("hidden");
  renderDemandCurve(state.orders, supply, reserve, sol.clearingPrice);
  log(`cleared at p* = ${sol.clearingPrice}; ${sol.totalCleared}/${supply} units allocated`, "ok");

  $("prove-btn").disabled = false;
  enableStep("step-prove");
  setRail(3);
}

// ---------- step 4: prove ----------
async function generateProof() {
  $("prove-btn").disabled = true;
  const sol = state.solution;
  const input = await buildInput(state.orders, sol.supply, sol.reserve, sol.clearingPrice, N);
  $("prove-status").innerHTML = `<span class="spinner"></span>generating Groth16 proof in your browser…`;
  log("running Groth16 prover (BN254) in-browser…");
  const t0 = performance.now();
  let proof, publicSignals;
  try {
    ({ proof, publicSignals } = await snarkjs.groth16.fullProve(input, WASM, ZKEY));
  } catch (e) {
    $("prove-status").innerHTML = `<span style="color:var(--red)">prover error: ${e.message}</span>`;
    log(`prover error: ${e.message}`, "err");
    $("prove-btn").disabled = false;
    return;
  }
  const dt = Math.round(performance.now() - t0);
  state.proof = proof;
  state.publicSignals = publicSignals;

  $("prove-status").innerHTML =
    `<span class="ok">✓ proof generated in ${dt} ms</span> · ${publicSignals.length} public signals`;
  $("public-signals").textContent = JSON.stringify(publicSignals, null, 2);
  $("signals-details").classList.remove("hidden");
  log(`proof generated in ${dt} ms (${publicSignals.length} public signals)`, "ok");

  renderReceipt(dt, proof, publicSignals);
  enableStep("step-verify");
  setRail(4);
  // chain into verification automatically for a smooth demo
  await verifyAll();
}

// ---------- step 5: verify ----------
function setVerify(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = `vstate ${cls}`;
}

async function verifyAll() {
  // local
  setVerify("local-state", "checking…", "pending");
  try {
    const vkey = await (await fetch(VKEY)).json();
    const ok = await snarkjs.groth16.verify(vkey, state.publicSignals, state.proof);
    setVerify("local-state", ok ? "✓ PASS" : "✗ FAIL", ok ? "pass" : "fail");
    log(`local snarkjs verify: ${ok ? "PASS" : "FAIL"}`, ok ? "ok" : "err");
  } catch (e) {
    setVerify("local-state", "error", "fail");
    log(`local verify error: ${e.message}`, "err");
  }

  // on-chain
  if (!state.deployment) {
    setVerify("chain-state", "no contract", "fail");
    return;
  }
  setVerify("chain-state", "simulating…", "pending");
  $("chain-sub").innerHTML = `Soroban <code>verify_clearing</code> · native BN254`;
  log(`submitting proof to Soroban verify_clearing on testnet…`, "info");
  try {
    const { ok } = await verifyOnChain({
      rpcUrl: RPC_URL,
      contractId: state.deployment.contractId,
      proof: state.proof,
      publicSignals: state.publicSignals,
      sourcePk: state.deployment.admin,
    });
    setVerify("chain-state", ok ? "✓ PASS" : "✗ FAIL", ok ? "pass" : "fail");
    $("chain-sub").innerHTML =
      `<a href="${state.deployment.explorer}" target="_blank" rel="noopener">view contract on stellar.expert ↗</a>`;
    log(`on-chain verify_clearing returned ${ok ? "TRUE ✓ — accepted by Stellar" : "FALSE"}`, ok ? "ok" : "err");
    if (ok) {
      $("cf-tx").innerHTML =
        `✅ <strong>Live on Stellar MAINNET</strong> — a real auction was settled under a ZK proof: ` +
        `<a href="https://stellar.expert/explorer/public/tx/${MAINNET_SETTLE_TX}" target="_blank" rel="noopener">settle tx ↗</a>` +
        ` · and a <strong>falsified clearing is rejected</strong> on mainnet too: ` +
        `<a href="https://stellar.expert/explorer/public/tx/${MAINNET_TAMPER_TX}" target="_blank" rel="noopener">tampered → false ↗</a>`;
      $("chain-facts").classList.remove("hidden");
      $("audit-row").classList.remove("hidden");
      setRail(5);
    }
  } catch (e) {
    setVerify("chain-state", "rpc error", "fail");
    const tx = state.deployment?.transactions?.verifyClearingHonest;
    if (tx) {
      $("chain-sub").innerHTML =
        `live RPC unavailable — see recorded on-chain proof ` +
        `<a href="https://stellar.expert/explorer/testnet/tx/${tx}" target="_blank" rel="noopener">tx ↗</a>`;
    }
    log(`on-chain RPC error: ${e.message}`, "err");
  }
}

// ---------- visual helpers: rail, demand curve, proof receipt ----------
function setRail(n) {
  const order = ["step-auction", "step-bids", "step-clear", "step-prove", "step-verify"];
  const rail = $("rail");
  if (!rail) return;
  rail.querySelectorAll("li").forEach((li) => {
    const num = order.indexOf(li.dataset.step) + 1;
    li.classList.toggle("done", num < n);
    li.classList.toggle("active", num === n);
  });
}

function demandAt(orders, p) {
  return orders.reduce((a, o) => a + (Number(o.price) >= p ? Number(o.quantity) : 0), 0);
}

const shortNum = (s) =>
  s && String(s).length > 16 ? `${String(s).slice(0, 10)}…${String(s).slice(-6)}` : String(s);

function renderReceipt(ms, proof, publicSignals) {
  const el = $("receipt");
  el.innerHTML = `
    <div class="receipt-grid">
      <div><b>${ms} ms</b><span>prove time · in your browser</span></div>
      <div><b>~4,035</b><span>R1CS constraints</span></div>
      <div><b>${publicSignals.length}</b><span>public signals</span></div>
      <div><b>3 points</b><span>constant-size proof</span></div>
    </div>
    <div class="proof-points">
      <div><span class="pp">A</span><code>${shortNum(proof.pi_a?.[0])}</code></div>
      <div><span class="pp">B</span><code>${shortNum(proof.pi_b?.[0]?.[0])}</code></div>
      <div><span class="pp">C</span><code>${shortNum(proof.pi_c?.[0])}</code></div>
    </div>
    <p class="receipt-note">A Groth16 proof is three curve points — the same tiny size whether it clears 6 bids or 6,000.</p>`;
  el.classList.remove("hidden");
}

function renderDemandCurve(orders, supply, reserve, pStar) {
  const wrap = $("demand-curve");
  const ineq = $("ineq");
  if (!wrap) return;
  pStar = Number(pStar);
  supply = Number(supply);
  reserve = Number(reserve);
  const active = orders.filter((o) => Number(o.quantity) > 0);
  const B = [...new Set(active.map((o) => Number(o.price)))].sort((a, b) => a - b);
  if (B.length === 0) { wrap.innerHTML = ""; return; }
  const xMin = Math.min(reserve, B[0]) - 1;
  const xMax = B[B.length - 1] + 1;
  const dTotal = demandAt(orders, xMin);
  const yLabelTop = Math.max(dTotal, supply);
  const yTop = yLabelTop * 1.18;

  const W = 640, H = 250, padL = 56, padR = 18, padT = 20, padB = 40;
  const sx = (p) => padL + ((p - xMin) / (xMax - xMin)) * (W - padL - padR);
  const sy = (d) => H - padB - (d / yTop) * (H - padT - padB);

  const pts = [[xMin, demandAt(orders, B[0])], [B[0], demandAt(orders, B[0])]];
  for (let k = 1; k < B.length; k++) {
    pts.push([B[k - 1], demandAt(orders, B[k])]);
    pts.push([B[k], demandAt(orders, B[k])]);
  }
  pts.push([B[B.length - 1], 0], [xMax, 0]);
  const path = pts
    .map((p, i) => `${i ? "L" : "M"} ${sx(p[0]).toFixed(1)} ${sy(p[1]).toFixed(1)}`)
    .join(" ");
  const areaPath = `${path} L ${sx(xMax).toFixed(1)} ${sy(0).toFixed(1)} L ${sx(xMin).toFixed(1)} ${sy(0).toFixed(1)} Z`;

  const dStar = demandAt(orders, pStar);
  const dStarNext = demandAt(orders, pStar + 1);
  const ySupply = sy(supply);
  const ticks = [...new Set([xMin + 1, ...B])]
    .map((p) => `<text x="${sx(p).toFixed(1)}" y="${H - 14}" class="ax">${p}</text>`)
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img"
         aria-label="Demand curve with clearing price p*">
      <path d="${areaPath}" class="dc-area" />
      <line x1="${padL}" y1="${sy(0)}" x2="${W - padR}" y2="${sy(0)}" class="dc-axis" />
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${sy(0)}" class="dc-axis" />
      <line x1="${padL}" y1="${ySupply.toFixed(1)}" x2="${W - padR}" y2="${ySupply.toFixed(1)}" class="dc-supply" />
      <text x="${W - padR}" y="${(ySupply - 6).toFixed(1)}" class="dc-supply-lbl" text-anchor="end">supply = ${supply}</text>
      <path d="${path}" class="dc-curve" />
      <line x1="${sx(pStar).toFixed(1)}" y1="${padT}" x2="${sx(pStar).toFixed(1)}" y2="${sy(0)}" class="dc-pstar" />
      <circle cx="${sx(pStar).toFixed(1)}" cy="${sy(dStar).toFixed(1)}" r="5" class="dc-dot-ok" />
      <circle cx="${sx(pStar + 1).toFixed(1)}" cy="${sy(dStarNext).toFixed(1)}" r="5" class="dc-dot-lo" />
      <text x="${sx(pStar).toFixed(1)}" y="${padT + 1}" class="dc-pstar-lbl" text-anchor="middle">p* = ${pStar}</text>
      ${ticks}
      <text x="${padL - 8}" y="${(sy(yLabelTop) + 4).toFixed(1)}" class="ax" text-anchor="end">${Math.round(yLabelTop)}</text>
      <text transform="translate(14 ${((padT + sy(0)) / 2).toFixed(1)}) rotate(-90)" class="ax-title" text-anchor="middle">cumulative demand D(p)</text>
      <text x="${((padL + W - padR) / 2).toFixed(1)}" y="${H - 1}" class="ax-title" text-anchor="middle">price</text>
    </svg>`;

  if (ineq) {
    const ok1 = dStar >= supply, ok2 = dStarNext < supply;
    ineq.innerHTML = `
      <span class="ineq-pill ${ok1 ? "good" : "bad"}">D(${pStar}) = ${dStar} ${ok1 ? "≥" : "<"} ${supply}${ok1 ? " ✓" : " ✗"}</span>
      <span class="ineq-pill ${ok2 ? "good" : "bad"}">D(${pStar + 1}) = ${dStarNext} ${ok2 ? "<" : "≥"} ${supply}${ok2 ? " ✓" : " ✗"}</span>
      <span class="ineq-cap">these two inequalities alone pin the price — and they're exactly what the Groth16 proof certifies on-chain, with no bids ever revealed or sorted.</span>`;
  }
}

// ---------- audit: falsify a public input, expect on-chain rejection ----------
// Public signal layout (20):
//   [fill[0..7], totalCleared, supply, reserve, clearingPrice, commitments[0..7]]
const ATTACKS = {
  "price-up": { label: "Overstate clearing price (+1)", idx: 11, delta: 1n },
  "price-down": { label: "Understate clearing price (−1)", idx: 11, delta: -1n },
  "supply": { label: "Over-issue supply (+100)", idx: 9, delta: 100n },
  "commit": { label: "Swap a sealed bid commitment", idx: 12, delta: 1n },
};

async function runAttack(kind) {
  const a = ATTACKS[kind];
  if (!a || !state.proof || !state.deployment) return;
  const btn = document.querySelector(`[data-attack="${kind}"]`);
  if (btn) btn.disabled = true;

  const tampered = [...state.publicSignals];
  const real = BigInt(tampered[a.idx]);
  let faked = real + a.delta;
  if (faked < 0n) faked = real + 1n;
  tampered[a.idx] = faked.toString();

  const row = document.createElement("div");
  row.className = "al-row";
  row.innerHTML =
    `<span class="al-what">${a.label}</span>` +
    `<span class="al-verdict pending">asking the chain…</span>`;
  $("audit-log").appendChild(row);
  const verdict = row.querySelector(".al-verdict");
  log(`audit: ${a.label} — resubmitting the real proof with a falsified public input…`, "info");

  try {
    const { ok } = await verifyOnChain({
      rpcUrl: RPC_URL,
      contractId: state.deployment.contractId,
      proof: state.proof,
      publicSignals: tampered,
      sourcePk: state.deployment.admin,
    });
    if (ok) {
      verdict.textContent = "⚠ chain accepted — anomaly";
      verdict.className = "al-verdict anomaly";
      log(`audit anomaly: chain accepted a falsified input (${a.label})`, "err");
    } else {
      verdict.textContent = "✗ rejected on-chain";
      verdict.className = "al-verdict rejected";
      log(`audit: ${a.label} → REJECTED ✓ — the proof cannot lie`, "ok");
    }
  } catch (e) {
    verdict.textContent = "rpc error";
    verdict.className = "al-verdict";
    log(`audit RPC error: ${e.message}`, "err");
  }
  if (btn) btn.disabled = false;
}

// ---------- wire up ----------
function init() {
  renderBids();
  loadDeployment();
  $("seal-btn").addEventListener("click", () => sealBids().catch((e) => log(e.message, "err")));
  $("clear-btn").addEventListener("click", clearAuction);
  $("prove-btn").addEventListener("click", () => generateProof().catch((e) => log(e.message, "err")));
  document.querySelectorAll("[data-attack]").forEach((b) =>
    b.addEventListener("click", () => runAttack(b.dataset.attack).catch((e) => log(e.message, "err")))
  );
  $("reset-bids").addEventListener("click", () => {
    state.orders = structuredClone(SAMPLE);
    $("supply").value = 1000;
    $("reserve").value = 95;
    renderBids();
    resetFromBids();
    log("reset to sample auction");
  });
  $("supply").addEventListener("input", resetFromBids);
  $("reserve").addEventListener("input", resetFromBids);
  $("clear-log").addEventListener("click", () => ($("log").innerHTML = ""));
  setRail(1);
  log("Astraea ready — seal bids to begin", "info");
}

init();
