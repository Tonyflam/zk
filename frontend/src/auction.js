// Astraea — browser auction library. Mirrors scripts/auction.js exactly so the
// in-browser proof matches the reference clearing rule enforced by the circuit.
import { buildPoseidon } from "circomlibjs";

let _poseidon = null;
async function getPoseidon() {
  if (!_poseidon) _poseidon = await buildPoseidon();
  return _poseidon;
}

/** Poseidon(price, quantity, blinding, bidder) as a decimal string. */
export async function commit(order) {
  const p = await getPoseidon();
  const h = p([
    BigInt(order.price),
    BigInt(order.quantity),
    BigInt(order.blinding),
    BigInt(order.bidder),
  ]);
  return p.F.toString(h);
}

/** A padding slot — Poseidon(0,0,0,0); contributes zero demand and never wins. */
export const PAD = { price: 0, quantity: 0, blinding: 0, bidder: 0 };

/**
 * Canonical uniform-price clearing.
 *   D(p) = total quantity of orders priced >= p.
 *   p* = largest price (>= reserve) with D(p*) >= supply; then D(p*+1) < supply.
 */
export function solveClearing(orders, supply, reserve) {
  const S = BigInt(supply);
  const r = BigInt(reserve);
  const D = (p) =>
    orders.reduce((a, o) => a + (BigInt(o.price) >= p ? BigInt(o.quantity) : 0n), 0n);

  const prices = [...new Set(orders.map((o) => BigInt(o.price)).filter((p) => p >= r))].sort(
    (a, b) => (a < b ? 1 : a > b ? -1 : 0)
  );

  let pStar = null;
  for (const p of prices) {
    if (D(p) >= S) {
      pStar = p;
      break;
    }
  }
  if (pStar === null) {
    return { oversubscribed: false, clearingPrice: null, fills: [], totalCleared: 0n };
  }

  const Dabove = orders.reduce(
    (a, o) => a + (BigInt(o.price) > pStar ? BigInt(o.quantity) : 0n),
    0n
  );
  let remaining = S - Dabove;
  const fills = orders.map((o) => {
    const price = BigInt(o.price);
    const qty = BigInt(o.quantity);
    if (price > pStar) return qty;
    if (price === pStar) {
      const take = qty < remaining ? qty : remaining;
      remaining -= take;
      return take;
    }
    return 0n;
  });
  const totalCleared = fills.reduce((a, b) => a + b, 0n);
  return { oversubscribed: true, clearingPrice: pStar, fills, totalCleared };
}

/** Build a snarkjs input object; pads real orders up to N slots. */
export async function buildInput(orders, supply, reserve, clearingPrice, N) {
  const padded = [...orders];
  while (padded.length < N) padded.push({ ...PAD });
  if (padded.length !== N) throw new Error(`too many orders (${padded.length}) for N=${N}`);

  const commitments = [];
  for (const o of padded) commitments.push(await commit(o));

  const s = (x) => BigInt(x).toString();
  return {
    supply: s(supply),
    reserve: s(reserve),
    clearingPrice: s(clearingPrice),
    commitments,
    price: padded.map((o) => s(o.price)),
    quantity: padded.map((o) => s(o.quantity)),
    blinding: padded.map((o) => s(o.blinding)),
    bidder: padded.map((o) => s(o.bidder)),
  };
}
