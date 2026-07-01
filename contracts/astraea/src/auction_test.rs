#![cfg(test)]
//! End-to-end settlement test: drive the full auction lifecycle on-chain and
//! settle it with the *real* snarkjs proof from `testdata.rs`. The contract
//! rebuilds the circuit's public signals from its own committed state, verifies
//! the BN254 proof natively, then escrow is released to the exact winners.

use crate::testdata::*;
use crate::verifier::{Proof, Vk};
use crate::{Astraea, AstraeaClient, Status};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, BytesN, Env, Vec};

fn u64_be(s: &[u8; 32]) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&s[24..32]);
    u64::from_be_bytes(b)
}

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

#[test]
fn full_auction_settles_with_real_proof() {
    let env = Env::default();
    env.mock_all_auths();

    // Decode auction parameters straight from the proof's public signals so the
    // on-chain state is guaranteed to match what was proven.
    let supply = u64_be(&PUB_SIGNALS[9]);
    let reserve = u64_be(&PUB_SIGNALS[10]);
    let clearing = u64_be(&PUB_SIGNALS[11]);
    let total_cleared = u64_be(&PUB_SIGNALS[8]);
    assert_eq!(supply, 1000);
    assert_eq!(reserve, 95);
    assert_eq!(clearing, 97);
    assert_eq!(total_cleared, 1000);

    let mut fills: Vec<u64> = Vec::new(&env);
    for i in 0..8 {
        fills.push_back(u64_be(&PUB_SIGNALS[i]));
    }
    // 6 real bids (slots 0..5); slots 6,7 are PAD and padded on-chain.
    let n_real = 6usize;
    let fill_vals = [400u64, 300, 300, 0, 0, 0];
    let collat: [i128; 6] = [40_000, 30_000, 30_000, 5_000, 5_000, 5_000];

    // ---- token setup ----
    let admin = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let quote_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let asset = asset_sac.address();
    let quote = quote_sac.address();
    let asset_admin = token::StellarAssetClient::new(&env, &asset);
    let quote_admin = token::StellarAssetClient::new(&env, &quote);
    let asset_tok = token::TokenClient::new(&env, &asset);
    let quote_tok = token::TokenClient::new(&env, &quote);

    asset_admin.mint(&seller, &(supply as i128));

    let mut bidders: alloc_vec::Vec<Address> = alloc_vec::Vec::new();
    for i in 0..n_real {
        let b = Address::generate(&env);
        quote_admin.mint(&b, &collat[i]);
        bidders.push(b);
    }

    // ---- deploy + initialize ----
    let contract_id = env.register(Astraea, ());
    let client = AstraeaClient::new(&env, &contract_id);
    client.initialize(&admin, &build_vk(&env));

    let now = env.ledger().timestamp();
    let deadline = now + 1_000;
    let id = client.create_auction(&seller, &asset, &quote, &supply, &reserve, &deadline);

    // seller's asset is now escrowed
    assert_eq!(asset_tok.balance(&seller), 0);
    assert_eq!(asset_tok.balance(&contract_id), supply as i128);

    // ---- commit sealed bids in circuit order ----
    for i in 0..n_real {
        let commitment = BytesN::from_array(&env, &PUB_SIGNALS[12 + i]);
        let slot = client.commit_bid(&id, &bidders[i], &commitment, &collat[i]);
        assert_eq!(slot, i as u32);
    }
    // all collateral escrowed
    let total_collat: i128 = collat.iter().sum();
    assert_eq!(quote_tok.balance(&contract_id), total_collat);

    // ---- close + settle under the real proof ----
    env.ledger().set_timestamp(deadline + 1);
    client.close(&id);

    client.settle(&id, &clearing, &fills, &total_cleared, &build_proof(&env));

    let a = client.get_auction(&id);
    assert_eq!(a.status, Status::Settled);
    assert_eq!(a.clearing_price, 97);
    assert_eq!(a.total_cleared, 1000);
    for i in 0..n_real {
        assert_eq!(a.bids.get(i as u32).unwrap().fill, fill_vals[i]);
    }

    // ---- everyone claims ----
    for i in 0..n_real {
        client.claim(&id, &(i as u32));
    }

    // winners hold their asset; losers hold none
    assert_eq!(asset_tok.balance(&bidders[0]), 400);
    assert_eq!(asset_tok.balance(&bidders[1]), 300);
    assert_eq!(asset_tok.balance(&bidders[2]), 300);
    assert_eq!(asset_tok.balance(&bidders[3]), 0);
    assert_eq!(asset_tok.balance(&bidders[4]), 0);
    assert_eq!(asset_tok.balance(&bidders[5]), 0);

    // seller received uniform-price proceeds = total_cleared * clearing
    assert_eq!(quote_tok.balance(&seller), 97_000);

    // winners refunded collateral minus cost; losers refunded in full
    assert_eq!(quote_tok.balance(&bidders[0]), 40_000 - 400 * 97);
    assert_eq!(quote_tok.balance(&bidders[1]), 30_000 - 300 * 97);
    assert_eq!(quote_tok.balance(&bidders[2]), 30_000 - 300 * 97);
    assert_eq!(quote_tok.balance(&bidders[3]), 5_000);
    assert_eq!(quote_tok.balance(&bidders[4]), 5_000);
    assert_eq!(quote_tok.balance(&bidders[5]), 5_000);

    // contract fully drained: all asset delivered, all quote routed
    assert_eq!(asset_tok.balance(&contract_id), 0);
    assert_eq!(quote_tok.balance(&contract_id), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")] // InvalidProof
fn settle_rejects_wrong_clearing_price() {
    let env = Env::default();
    env.mock_all_auths();

    let supply = u64_be(&PUB_SIGNALS[9]);
    let reserve = u64_be(&PUB_SIGNALS[10]);
    let total_cleared = u64_be(&PUB_SIGNALS[8]);
    let mut fills: Vec<u64> = Vec::new(&env);
    for i in 0..8 {
        fills.push_back(u64_be(&PUB_SIGNALS[i]));
    }

    let admin = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let quote_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let asset = asset_sac.address();
    let quote = quote_sac.address();
    token::StellarAssetClient::new(&env, &asset).mint(&seller, &(supply as i128));

    let contract_id = env.register(Astraea, ());
    let client = AstraeaClient::new(&env, &contract_id);
    client.initialize(&admin, &build_vk(&env));
    let deadline = env.ledger().timestamp() + 1_000;
    let id = client.create_auction(&seller, &asset, &quote, &supply, &reserve, &deadline);
    for i in 0..6usize {
        let b = Address::generate(&env);
        token::StellarAssetClient::new(&env, &quote).mint(&b, &50_000);
        let commitment = BytesN::from_array(&env, &PUB_SIGNALS[12 + i]);
        client.commit_bid(&id, &b, &commitment, &50_000);
    }
    env.ledger().set_timestamp(deadline + 1);
    client.close(&id);

    // Lie: claim clearing price 98 instead of the true 97. The proof cannot validate.
    client.settle(&id, &98u64, &fills, &total_cleared, &build_proof(&env));
}

mod alloc_vec {
    //! Tiny std `Vec` shim usable inside `#[no_std]` test modules (tests link std).
    extern crate std;
    pub use std::vec::Vec;
}
