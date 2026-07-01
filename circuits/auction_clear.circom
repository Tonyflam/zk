pragma circom 2.1.6;

include "poseidon.circom";
include "comparators.circom";
include "bitify.circom";

/*
 *  Astraea — uniform-price sealed-bid call auction clearing proof.
 *  --------------------------------------------------------------
 *  A seller offers `supply` units of an asset. Bidders post sealed orders
 *  on-chain as commitments  C_i = Poseidon(price_i, quantity_i, blinding_i, bidder_i).
 *  After the auction closes, a single uniform clearing price p* is determined and
 *  every winner pays p*. This circuit proves, WITHOUT revealing the losing bids,
 *  that the published clearing price and per-order fills are exactly the canonical,
 *  fair result of the committed order book.
 *
 *  Clearing rule (integer price ticks), with D(p) = total quantity of orders priced >= p:
 *    (A)  D(p*)     >= supply          // including the marginal price, supply is covered
 *    (B)  D(p*+1)   <  supply          // strictly above the marginal price it is not
 *    (C)  p*        >= reserve         // never clears below the seller's reserve
 *  (A)&(B) pin p* uniquely. No in-circuit sorting is required — only O(N) comparators.
 *
 *  Fills:
 *    - orders priced strictly above p*  : filled fully.
 *    - orders priced exactly at  p*     : share the residual supply by ON-CHAIN COMMIT
 *                                         ORDER (array index) — a public, fair tie-break.
 *    - orders priced below p*           : not filled (stay sealed; only "lost" is learned).
 *
 *  Why ZK is load-bearing: losing prices/quantities are NEVER revealed, yet anyone can
 *  verify the seller did not fake a higher price (would break A), favour a friend with a
 *  lower price (would break B), or insert/drop orders (commitment set is public & bound).
 */
template AuctionClear(N, BITS, SUMBITS) {
    // ----------------------------- Public inputs -----------------------------
    signal input supply;            // S : units offered by the seller
    signal input reserve;           // r : seller's minimum acceptable price
    signal input clearingPrice;     // p*: claimed uniform clearing price
    signal input commitments[N];    // on-chain sealed order commitments (fixed slots; pad = Poseidon(0,0,0,0))

    // ----------------------------- Private witness ---------------------------
    signal input price[N];          // p_i
    signal input quantity[N];       // q_i
    signal input blinding[N];       // r_i (hiding randomness)
    signal input bidder[N];         // identity field bound into the commitment

    // ----------------------------- Public outputs ----------------------------
    signal output fill[N];          // units filled for order i (0 for losers / pads)
    signal output totalCleared;     // sum of fills (== supply when oversubscribed)

    // (1) Commitment openings: each public commitment opens to the private order.
    component H[N];
    for (var i = 0; i < N; i++) {
        H[i] = Poseidon(4);
        H[i].inputs[0] <== price[i];
        H[i].inputs[1] <== quantity[i];
        H[i].inputs[2] <== blinding[i];
        H[i].inputs[3] <== bidder[i];
        H[i].out === commitments[i];
    }

    // (2) Range checks: prices/quantities are non-negative and bounded.
    component rcP[N];
    component rcQ[N];
    for (var i = 0; i < N; i++) {
        rcP[i] = Num2Bits(BITS);
        rcP[i].in <== price[i];
        rcQ[i] = Num2Bits(BITS);
        rcQ[i].in <== quantity[i];
    }
    component rcPrice = Num2Bits(BITS);   rcPrice.in  <== clearingPrice;
    component rcReserve = Num2Bits(BITS); rcReserve.in <== reserve;
    component rcSupply = Num2Bits(SUMBITS); rcSupply.in <== supply;

    // (3) Clearing price respects the reserve: p* >= r.
    component pGEr = GreaterEqThan(BITS);
    pGEr.in[0] <== clearingPrice;
    pGEr.in[1] <== reserve;
    pGEr.out === 1;

    // (4) Per-order position relative to the clearing price.
    component gt[N];
    component eq[N];
    signal above[N];     // 1 iff price_i >  p*
    signal atMargin[N];  // 1 iff price_i == p*
    for (var i = 0; i < N; i++) {
        gt[i] = GreaterThan(BITS);
        gt[i].in[0] <== price[i];
        gt[i].in[1] <== clearingPrice;
        above[i] <== gt[i].out;

        eq[i] = IsEqual();
        eq[i].in[0] <== price[i];
        eq[i].in[1] <== clearingPrice;
        atMargin[i] <== eq[i].out;
    }

    // (5) Demand aggregates.
    //     Dabove = D(p*+1) = sum of quantities strictly above p*.
    //     Dat    = sum of quantities exactly at p*.
    signal aboveQty[N];
    signal atQty[N];
    var dAbove = 0;
    var dAt = 0;
    for (var i = 0; i < N; i++) {
        aboveQty[i] <== above[i] * quantity[i];
        atQty[i]    <== atMargin[i] * quantity[i];
        dAbove += aboveQty[i];
        dAt    += atQty[i];
    }
    signal Dabove; Dabove <== dAbove;
    signal Dp;     Dp     <== dAbove + dAt;   // D(p*)

    // (6) Clearing inequalities pin p* uniquely.
    component ADp = GreaterEqThan(SUMBITS);   // (A) D(p*) >= supply
    ADp.in[0] <== Dp;
    ADp.in[1] <== supply;
    ADp.out === 1;

    component BDa = LessThan(SUMBITS);         // (B) D(p*+1) < supply
    BDa.in[0] <== Dabove;
    BDa.in[1] <== supply;
    BDa.out === 1;

    // (7) Residual supply for the marginal price is allocated by commit order (index).
    signal remaining; remaining <== supply - Dabove;   // > 0 by (B)
    signal rem[N+1];  rem[0] <== remaining;
    signal minv[N];                                     // min(quantity_i, rem_i)
    signal take[N];                                     // marginal allocation to order i
    component ltm[N];
    for (var i = 0; i < N; i++) {
        ltm[i] = LessThan(SUMBITS);
        ltm[i].in[0] <== quantity[i];
        ltm[i].in[1] <== rem[i];
        // minv = (quantity_i < rem_i) ? quantity_i : rem_i   (one multiplication)
        minv[i] <== rem[i] + ltm[i].out * (quantity[i] - rem[i]);
        // only orders exactly at the margin draw from the residual
        take[i] <== atMargin[i] * minv[i];
        rem[i+1] <== rem[i] - take[i];
    }
    rem[N] === 0;   // all residual supply must be allocated -> enforces (A) is tight & fills canonical

    // (8) Final fills and total cleared.
    var tc = 0;
    for (var i = 0; i < N; i++) {
        fill[i] <== aboveQty[i] + take[i];   // below margin contributes 0
        tc += fill[i];
    }
    totalCleared <== tc;
}

// N = order slots, BITS = bit-width of an individual price/quantity,
// SUMBITS = bit-width of cumulative demand / supply.
component main { public [ supply, reserve, clearingPrice, commitments ] } = AuctionClear(8, 32, 64);
