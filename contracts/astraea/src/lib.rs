#![no_std]
//! # Astraea — sealed-bid uniform-price auction, settled under a ZK proof on Stellar
//!
//! Bidders submit *sealed* orders as Poseidon commitments. After the bidding
//! window closes, anyone can compute the single uniform clearing price off-chain
//! and submit a Groth16 proof that the price and the per-bidder fills are the
//! unique correct clearing of the committed orders (demand ≥ supply just above
//! the price is false, at/above the price is true, price ≥ reserve). The Soroban
//! contract **verifies that proof natively (BN254 pairing)** and only then moves
//! escrowed funds. Losing bids are never revealed — only that their fill is zero.
//!
//! The proof is load-bearing: settlement is impossible without a valid proof,
//! and the proof binds to the exact commitments, supply and reserve held on-chain.

mod verifier;

#[cfg(test)]
mod auction_test;
#[cfg(test)]
mod testdata;
#[cfg(test)]
mod verifier_test;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token, Address, BytesN,
    Env, Vec,
};

pub use verifier::{Proof, Vk};

/// Number of bid slots the circuit is compiled for (circuit constant N).
pub const MAX_BIDDERS: u32 = 8;

/// Poseidon(0,0,0,0) — canonical padding commitment for empty bid slots, matching
/// the prover's PAD order so the on-chain and in-circuit commitment vectors agree.
const PAD_COMMITMENT: [u8; 32] = [
    0x05, 0x32, 0xfd, 0x43, 0x6e, 0x19, 0xc7, 0x0e, 0x51, 0x20, 0x96, 0x94, 0xd9, 0xc2, 0x15, 0x25,
    0x09, 0x37, 0x92, 0x1b, 0x8b, 0x79, 0x06, 0x04, 0x88, 0xc1, 0x20, 0x6d, 0xb7, 0x3e, 0x99, 0x46,
];

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    AuctionNotFound = 3,
    NotOpen = 4,
    NotClosed = 5,
    NotSettled = 6,
    DeadlinePassed = 7,
    DeadlineNotReached = 8,
    AuctionFull = 9,
    InvalidProof = 10,
    BadPublicInputs = 11,
    AlreadyClaimed = 12,
    InsufficientCollateral = 13,
    InvalidParams = 14,
    InvalidSlot = 15,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    Closed,
    Settled,
}

/// One sealed bid. The opening (price/quantity/blinding) is never revealed on-chain;
/// only `commitment` is stored, and after settlement only `fill` (which may be 0).
#[contracttype]
#[derive(Clone)]
pub struct Bid {
    pub bidder: Address,
    pub commitment: BytesN<32>,
    pub collateral: i128,
    pub fill: u64,
    pub claimed: bool,
}

#[contracttype]
#[derive(Clone)]
pub struct Auction {
    pub seller: Address,
    /// Token being sold (e.g. a tokenized treasury bill).
    pub asset: Address,
    /// Token used for payment / collateral (e.g. a USD stablecoin).
    pub quote: Address,
    pub supply: u64,
    pub reserve: u64,
    pub commit_deadline: u64,
    pub status: Status,
    pub clearing_price: u64,
    pub total_cleared: u64,
    pub bids: Vec<Bid>,
}

#[contracttype]
pub enum DataKey {
    Admin,
    Vk,
    Count,
    Auction(u32),
}

#[contract]
pub struct Astraea;

#[contractimpl]
impl Astraea {
    /// One-time setup: store the admin and the fixed circuit verifying key.
    pub fn initialize(env: Env, admin: Address, vk: Vk) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic_with_error!(&env, Error::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Vk, &vk);
        env.storage().instance().set(&DataKey::Count, &0u32);
    }

    /// Open a new auction. The seller escrows `supply` units of `asset` into the contract.
    pub fn create_auction(
        env: Env,
        seller: Address,
        asset: Address,
        quote: Address,
        supply: u64,
        reserve: u64,
        commit_deadline: u64,
    ) -> u32 {
        seller.require_auth();
        if supply == 0 || reserve == 0 || commit_deadline <= env.ledger().timestamp() {
            panic_with_error!(&env, Error::InvalidParams);
        }
        token::TokenClient::new(&env, &asset).transfer(
            &seller,
            &env.current_contract_address(),
            &(supply as i128),
        );
        let id: u32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        let auction = Auction {
            seller,
            asset,
            quote,
            supply,
            reserve,
            commit_deadline,
            status: Status::Open,
            clearing_price: 0,
            total_cleared: 0,
            bids: Vec::new(&env),
        };
        env.storage()
            .persistent()
            .set(&DataKey::Auction(id), &auction);
        env.storage().instance().set(&DataKey::Count, &(id + 1));
        id
    }

    /// Submit a sealed bid (Poseidon commitment) and escrow `collateral` of the quote token.
    /// Returns the bid's slot index, which fixes its marginal tie-break priority.
    pub fn commit_bid(
        env: Env,
        id: u32,
        bidder: Address,
        commitment: BytesN<32>,
        collateral: i128,
    ) -> u32 {
        bidder.require_auth();
        let mut a = Self::load(&env, id);
        if a.status != Status::Open {
            panic_with_error!(&env, Error::NotOpen);
        }
        if env.ledger().timestamp() > a.commit_deadline {
            panic_with_error!(&env, Error::DeadlinePassed);
        }
        if a.bids.len() >= MAX_BIDDERS {
            panic_with_error!(&env, Error::AuctionFull);
        }
        if collateral <= 0 {
            panic_with_error!(&env, Error::InvalidParams);
        }
        token::TokenClient::new(&env, &a.quote).transfer(
            &bidder,
            &env.current_contract_address(),
            &collateral,
        );
        let slot = a.bids.len();
        a.bids.push_back(Bid {
            bidder,
            commitment,
            collateral,
            fill: 0,
            claimed: false,
        });
        Self::store(&env, id, &a);
        slot
    }

    /// Close bidding once the deadline has passed. After this, only `settle` can run.
    pub fn close(env: Env, id: u32) {
        let mut a = Self::load(&env, id);
        if a.status != Status::Open {
            panic_with_error!(&env, Error::NotOpen);
        }
        if env.ledger().timestamp() <= a.commit_deadline {
            panic_with_error!(&env, Error::DeadlineNotReached);
        }
        a.status = Status::Closed;
        Self::store(&env, id, &a);
    }

    /// Settle the auction. Anyone may submit the off-chain-computed `clearing_price`,
    /// per-slot `fills`, `total_cleared` and a Groth16 `proof`. The contract rebuilds
    /// the circuit's public-signal vector from its *own* committed state and verifies
    /// the proof natively; only a genuinely correct clearing can pass.
    pub fn settle(
        env: Env,
        id: u32,
        clearing_price: u64,
        fills: Vec<u64>,
        total_cleared: u64,
        proof: Proof,
    ) {
        let mut a = Self::load(&env, id);
        if a.status != Status::Closed {
            panic_with_error!(&env, Error::NotClosed);
        }
        if fills.len() != MAX_BIDDERS {
            panic_with_error!(&env, Error::BadPublicInputs);
        }

        let public = Self::public_signals(&env, &a, clearing_price, &fills, total_cleared);
        let vk: Vk = env
            .storage()
            .instance()
            .get(&DataKey::Vk)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized));
        if !verifier::verify(&env, &vk, &proof, &public) {
            panic_with_error!(&env, Error::InvalidProof);
        }

        let mut i = 0u32;
        while i < a.bids.len() {
            let mut b = a.bids.get(i).unwrap();
            b.fill = fills.get(i).unwrap();
            a.bids.set(i, b);
            i += 1;
        }
        a.clearing_price = clearing_price;
        a.total_cleared = total_cleared;
        a.status = Status::Settled;

        // Return any unsold supply to the seller (zero in the oversubscribed case).
        let unsold = a.supply.saturating_sub(total_cleared) as i128;
        if unsold > 0 {
            token::TokenClient::new(&env, &a.asset).transfer(
                &env.current_contract_address(),
                &a.seller,
                &unsold,
            );
        }
        Self::store(&env, id, &a);
    }

    /// Winner / loser settlement for a single slot. The recorded bidder claims their
    /// `fill` units at the uniform clearing price; unspent collateral is refunded.
    /// Losers (`fill == 0`) simply get their full collateral back. The opening is
    /// never disclosed — the proof already bound the fill to the commitment.
    pub fn claim(env: Env, id: u32, slot: u32) {
        let mut a = Self::load(&env, id);
        if a.status != Status::Settled {
            panic_with_error!(&env, Error::NotSettled);
        }
        if slot >= a.bids.len() {
            panic_with_error!(&env, Error::InvalidSlot);
        }
        let mut b = a.bids.get(slot).unwrap();
        b.bidder.require_auth();
        if b.claimed {
            panic_with_error!(&env, Error::AlreadyClaimed);
        }

        let cost = (b.fill as i128) * (a.clearing_price as i128);
        if cost > b.collateral {
            panic_with_error!(&env, Error::InsufficientCollateral);
        }

        let contract = env.current_contract_address();
        if b.fill > 0 {
            token::TokenClient::new(&env, &a.asset).transfer(
                &contract,
                &b.bidder,
                &(b.fill as i128),
            );
            token::TokenClient::new(&env, &a.quote).transfer(&contract, &a.seller, &cost);
        }
        let refund = b.collateral - cost;
        if refund > 0 {
            token::TokenClient::new(&env, &a.quote).transfer(&contract, &b.bidder, &refund);
        }
        b.claimed = true;
        a.bids.set(slot, b);
        Self::store(&env, id, &a);
    }

    // ---------- views ----------

    pub fn get_auction(env: Env, id: u32) -> Auction {
        Self::load(&env, id)
    }

    pub fn count(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    pub fn get_vk(env: Env) -> Vk {
        env.storage()
            .instance()
            .get(&DataKey::Vk)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized))
    }

    /// Stateless, permissionless on-chain audit of a clearing proof against the
    /// contract's configured verifying key. Returns whether the proof is valid for
    /// the given public signals. This is a public good (anyone can verify a clearing
    /// natively) and the most direct demonstration of ZK verification on Stellar.
    pub fn verify_clearing(env: Env, proof: Proof, public: Vec<BytesN<32>>) -> bool {
        let vk: Vk = env
            .storage()
            .instance()
            .get(&DataKey::Vk)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotInitialized));
        verifier::verify(&env, &vk, &proof, &public)
    }
}

impl Astraea {
    fn load(env: &Env, id: u32) -> Auction {
        env.storage()
            .persistent()
            .get(&DataKey::Auction(id))
            .unwrap_or_else(|| panic_with_error!(env, Error::AuctionNotFound))
    }

    fn store(env: &Env, id: u32, a: &Auction) {
        env.storage().persistent().set(&DataKey::Auction(id), a);
    }

    /// Reconstruct the circuit's public-signal vector in canonical order:
    /// [fill[0..N], totalCleared, supply, reserve, clearingPrice, commitments[0..N]].
    fn public_signals(
        env: &Env,
        a: &Auction,
        clearing_price: u64,
        fills: &Vec<u64>,
        total_cleared: u64,
    ) -> Vec<BytesN<32>> {
        let mut sig: Vec<BytesN<32>> = Vec::new(env);
        let mut i = 0u32;
        while i < MAX_BIDDERS {
            sig.push_back(fr_u64(env, fills.get(i).unwrap()));
            i += 1;
        }
        sig.push_back(fr_u64(env, total_cleared));
        sig.push_back(fr_u64(env, a.supply));
        sig.push_back(fr_u64(env, a.reserve));
        sig.push_back(fr_u64(env, clearing_price));
        let mut j = 0u32;
        while j < MAX_BIDDERS {
            if j < a.bids.len() {
                sig.push_back(a.bids.get(j).unwrap().commitment);
            } else {
                sig.push_back(BytesN::from_array(env, &PAD_COMMITMENT));
            }
            j += 1;
        }
        sig
    }
}

/// Encode a u64 as a 32-byte big-endian BN254 scalar field element.
fn fr_u64(env: &Env, v: u64) -> BytesN<32> {
    let mut b = [0u8; 32];
    b[24..32].copy_from_slice(&v.to_be_bytes());
    BytesN::from_array(env, &b)
}
