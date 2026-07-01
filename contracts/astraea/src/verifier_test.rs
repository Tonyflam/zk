#![cfg(test)]
//! Validates the on-chain Groth16/BN254 verifier against a *real* snarkjs proof
//! exported by `scripts/export_verifier.js` (see `testdata.rs`).

use crate::testdata::*;
use crate::verifier::{verify, Proof, Vk};
use soroban_sdk::{BytesN, Env, Vec};

fn build_vk(env: &Env) -> Vk {
    let mut ic = Vec::new(env);
    for p in VK_IC.iter() {
        ic.push_back(BytesN::from_array(env, p));
    }
    Vk {
        alpha: BytesN::from_array(env, &VK_ALPHA),
        beta: BytesN::from_array(env, &VK_BETA),
        gamma: BytesN::from_array(env, &VK_GAMMA),
        delta: BytesN::from_array(env, &VK_DELTA),
        ic,
    }
}

fn build_proof(env: &Env) -> Proof {
    Proof {
        a: BytesN::from_array(env, &PROOF_A),
        b: BytesN::from_array(env, &PROOF_B),
        c: BytesN::from_array(env, &PROOF_C),
    }
}

fn build_public(env: &Env) -> Vec<BytesN<32>> {
    let mut v = Vec::new(env);
    for s in PUB_SIGNALS.iter() {
        v.push_back(BytesN::from_array(env, s));
    }
    v
}

/// The genuine snarkjs proof must verify on-chain.
#[test]
fn honest_proof_verifies() {
    let env = Env::default();
    let ok = verify(&env, &build_vk(&env), &build_proof(&env), &build_public(&env));
    assert!(ok, "real snarkjs proof failed to verify on-chain");
}

/// A settler who lies about the clearing price (public signal #11) must be rejected.
/// All group elements stay valid, so the pairing simply does not equal 1.
#[test]
fn wrong_clearing_price_rejected() {
    let env = Env::default();
    let mut public = build_public(&env);
    let mut bad = [0u8; 32];
    bad[31] = 98; // honest clearing price is 97
    public.set(11, BytesN::from_array(&env, &bad));
    let ok = verify(&env, &build_vk(&env), &build_proof(&env), &public);
    assert!(!ok, "verifier accepted a falsified clearing price");
}

/// Tampering with a public fill amount (signal #0) must also be rejected.
#[test]
fn wrong_fill_rejected() {
    let env = Env::default();
    let mut public = build_public(&env);
    let mut bad = [0u8; 32];
    bad[31..32].copy_from_slice(&[123u8]);
    public.set(0, BytesN::from_array(&env, &bad));
    let ok = verify(&env, &build_vk(&env), &build_proof(&env), &public);
    assert!(!ok, "verifier accepted a falsified fill amount");
}

/// An inconsistent IC / public-input count is rejected without trapping.
#[test]
fn wrong_public_len_rejected() {
    let env = Env::default();
    let mut public = build_public(&env);
    public.pop_back();
    let ok = verify(&env, &build_vk(&env), &build_proof(&env), &public);
    assert!(!ok, "verifier accepted a malformed public-input vector");
}
