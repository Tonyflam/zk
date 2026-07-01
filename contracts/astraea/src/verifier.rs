//! Groth16 verifier over BN254, using Soroban's native pairing host functions.
//!
//! The verification equation (Groth16) is
//!   e(A, B) == e(alpha, beta) · e(vk_x, gamma) · e(C, delta)
//! which we check in the equivalent product-of-pairings == 1 form
//!   e(-A, B) · e(alpha, beta) · e(vk_x, gamma) · e(C, delta) == 1
//! where the linear combination of public inputs is
//!   vk_x = IC[0] + Σ_i public[i] · IC[i+1].
//!
//! All points are EIP-197 / Ethereum-compatible byte encodings (see
//! `scripts/export_verifier.js`), which is exactly what the Soroban BN254 host
//! functions consume.

use soroban_sdk::{
    contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    vec, BytesN, Env, Vec,
};

/// A Groth16 verifying key (BN254). `ic` has length `n_public + 1`.
#[contracttype]
#[derive(Clone)]
pub struct Vk {
    pub alpha: BytesN<64>,
    pub beta: BytesN<128>,
    pub gamma: BytesN<128>,
    pub delta: BytesN<128>,
    pub ic: Vec<BytesN<64>>,
}

/// A Groth16 proof (BN254): A, C in G1; B in G2.
#[contracttype]
#[derive(Clone)]
pub struct Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

/// Verify a Groth16 proof against `vk` for the given ordered `public` signals.
///
/// Returns `false` (rather than trapping) when the IC length is inconsistent or
/// the pairing relation does not hold. Note: if the proof's group elements are
/// not valid curve points / subgroup members, the host pairing call traps — the
/// honest pipeline always produces valid points, so a trap signals corruption.
pub fn verify(env: &Env, vk: &Vk, proof: &Proof, public: &Vec<BytesN<32>>) -> bool {
    if vk.ic.len() != public.len() + 1 {
        return false;
    }
    let bn = env.crypto().bn254();

    // vk_x = Σ scalar_i · IC_i, with scalar_0 = 1 and scalar_{i+1} = public_i.
    let mut points: Vec<Bn254G1Affine> = Vec::new(env);
    let mut scalars: Vec<Bn254Fr> = Vec::new(env);

    points.push_back(Bn254G1Affine::from_bytes(vk.ic.get(0).unwrap()));
    let mut one = [0u8; 32];
    one[31] = 1;
    scalars.push_back(Bn254Fr::from_bytes(BytesN::from_array(env, &one)));

    let n = public.len();
    let mut i = 0u32;
    while i < n {
        points.push_back(Bn254G1Affine::from_bytes(vk.ic.get(i + 1).unwrap()));
        scalars.push_back(Bn254Fr::from_bytes(public.get(i).unwrap()));
        i += 1;
    }
    let vk_x = bn.g1_msm(points, scalars);

    // pairing_check( [-A, alpha, vk_x, C], [B, beta, gamma, delta] ) == 1
    let neg_a = -Bn254G1Affine::from_bytes(proof.a.clone());
    let g1 = vec![
        env,
        neg_a,
        Bn254G1Affine::from_bytes(vk.alpha.clone()),
        vk_x,
        Bn254G1Affine::from_bytes(proof.c.clone()),
    ];
    let g2 = vec![
        env,
        Bn254G2Affine::from_bytes(proof.b.clone()),
        Bn254G2Affine::from_bytes(vk.beta.clone()),
        Bn254G2Affine::from_bytes(vk.gamma.clone()),
        Bn254G2Affine::from_bytes(vk.delta.clone()),
    ];
    bn.pairing_check(g1, g2)
}
