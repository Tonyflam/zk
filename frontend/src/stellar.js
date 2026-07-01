// Astraea — live on-chain verification against the deployed Soroban contract.
//
// Encodes a snarkjs Groth16 proof + public signals into the exact byte
// serialization the contract expects (EIP-197 big-endian, imaginary Fp2 first),
// builds a `verify_clearing(proof, public)` invocation, and simulates it on the
// Stellar testnet RPC — no wallet or signature needed for a read-only call.
import {
  Contract,
  TransactionBuilder,
  Account,
  Networks,
  BASE_FEE,
  xdr,
  scValToNative,
  rpc,
} from "@stellar/stellar-sdk";

const FR = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

function be32(dec) {
  const v = BigInt(dec);
  if (v < 0n || v >= FR) throw new Error(`field element out of range: ${dec}`);
  const out = new Uint8Array(32);
  let x = v;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

function concat(...arrs) {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

// snarkjs G1 = [x, y, "1"] -> 64 bytes
function g1Bytes(p) {
  return concat(be32(p[0]), be32(p[1]));
}
// snarkjs G2 = [[x_c0,x_c1],[y_c0,y_c1],["1","0"]] -> 128 bytes (imaginary Fp2 first)
function g2Bytes(p) {
  return concat(be32(p[0][1]), be32(p[0][0]), be32(p[1][1]), be32(p[1][0]));
}

function bytesScVal(u8) {
  return xdr.ScVal.scvBytes(Buffer.from(u8));
}

// Soroban #[contracttype] struct -> ScVal::Map keyed by field symbols (sorted).
function proofScVal(proof) {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("a"), val: bytesScVal(g1Bytes(proof.pi_a)) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("b"), val: bytesScVal(g2Bytes(proof.pi_b)) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("c"), val: bytesScVal(g1Bytes(proof.pi_c)) }),
  ]);
}

function publicScVal(publicSignals) {
  return xdr.ScVal.scvVec(publicSignals.map((s) => bytesScVal(be32(s))));
}

/**
 * Verify a proof against the deployed contract via RPC simulation.
 * @returns {Promise<{ok: boolean, raw: any}>}
 */
export async function verifyOnChain({ rpcUrl, contractId, proof, publicSignals, sourcePk }) {
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  const contract = new Contract(contractId);

  // Read-only simulation: a placeholder source with sequence 0 is sufficient;
  // the RPC never checks the source's existence or signature for simulation.
  const source = new Account(sourcePk, "0");
  const op = contract.call("verify_clearing", proofScVal(proof), publicScVal(publicSignals));

  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || "simulation failed");
  }
  const retval = sim.result?.retval;
  if (!retval) throw new Error("no return value from simulation");
  const ok = scValToNative(retval);
  return { ok: ok === true, raw: ok };
}
