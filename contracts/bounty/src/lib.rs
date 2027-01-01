//! Greenlight: a bounty that pays when a proof says the code passes.
//!
//! 1. A client locks a reward next to the acceptance suite that decides it.
//! 2. A solver commits to a solution. Only then does the contract draw the seed
//!    that generates the test cases, so nobody can hard-code the answers.
//! 3. The solver submits a RISC Zero proof that the committed solution passes on
//!    that seed, and that the attached bytes decrypt to it for this client.
//!    The contract stores the sealed solution and pays in the same call.
//! 4. If nobody claims before the deadline, the client takes the reward back.
//!
//! There is no admin, no upgrade path and no arbiter.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    token::TokenClient, Address, Bytes, BytesN, Env, IntoVal, String, Val,
};

#[cfg(test)]
mod real_proof;
#[cfg(test)]
mod test;

/// RISC Zero verifier, `NethermindEth/stellar-risc0-verifier`. It fails on a bad proof.
#[contractclient(name = "VerifierClient")]
pub trait Verifier {
    fn verify(env: Env, seal: Bytes, image_id: BytesN<32>, journal: BytesN<32>);
}

pub const MAX_TITLE: u32 = 100;
pub const MAX_SUITE: u32 = 32 * 1024;
/// 16 KiB of code plus 80 bytes of sealing overhead.
pub const MAX_DELIVERY: u32 = 16 * 1024 + 80;
pub const MAX_CASES: u32 = 256;
/// More than this per case is not practical to prove.
pub const MAX_FUEL: u64 = 10_000_000;
/// Leaves time to prove, and keeps the stored entries alive until the deadline.
pub const MIN_OPEN_SECONDS: u64 = 60 * 60;
pub const MAX_OPEN_SECONDS: u64 = 90 * 24 * 60 * 60;

const DAY_IN_LEDGERS: u32 = 17_280;
const ENTRY_TTL: u32 = 120 * DAY_IN_LEDGERS;
const INSTANCE_TTL: u32 = 120 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    /// This bounty does not exist.
    UnknownBounty = 1,
    /// This bounty is already closed.
    NotOpen = 2,
    /// The deadline has passed.
    DeadlinePassed = 3,
    /// The deadline has not passed yet.
    DeadlineNotReached = 4,
    /// The reward must be above zero, and the token must deliver all of it.
    BadReward = 5,
    /// The deadline must be between 1 hour and 90 days from now.
    BadDeadline = 6,
    /// The suite must be between 1 byte and 32 KiB.
    BadSuite = 7,
    /// Use 1 to 256 cases and 1 to 10,000,000 fuel per case.
    BadLimits = 8,
    /// The title must be 1 to 100 bytes long.
    BadTitle = 9,
    /// Commit to a solution before claiming.
    NotCommitted = 10,
    /// The sealed solution is empty or larger than 16 KiB.
    BadDelivery = 11,
    /// The proof does not match this bounty, commitment and seed.
    BadProof = 12,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Status {
    Open = 0,
    Paid = 1,
    Refunded = 2,
}

/// What a client fixes when posting. None of it can change afterwards.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terms {
    pub title: String,
    pub token: Address,
    pub reward: i128,
    /// Unix seconds. Claims are accepted up to and including this time.
    pub deadline: u64,
    /// X25519 key that the solution must be sealed to.
    pub client_key: BytesN<32>,
    pub cases: u32,
    pub fuel_per_case: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bounty {
    pub client: Address,
    pub terms: Terms,
    pub suite_hash: BytesN<32>,
    pub status: Status,
    /// Set once paid.
    pub solver: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attempt {
    pub commitment: BytesN<32>,
    pub seed: BytesN<32>,
}

#[contracttype]
enum Key {
    Verifier,
    ImageId,
    Count,
    Bounty(u32),
    Suite(u32),
    Attempt(u32, Address),
    Delivery(u32),
}

#[contractevent]
pub struct Posted {
    #[topic]
    pub id: u32,
    #[topic]
    pub client: Address,
    pub reward: i128,
}

#[contractevent]
pub struct Committed {
    #[topic]
    pub id: u32,
    #[topic]
    pub solver: Address,
    pub seed: BytesN<32>,
}

#[contractevent]
pub struct Paid {
    #[topic]
    pub id: u32,
    #[topic]
    pub solver: Address,
    pub reward: i128,
}

#[contractevent]
pub struct Refunded {
    #[topic]
    pub id: u32,
}

#[contract]
pub struct Greenlight;

#[contractimpl]
impl Greenlight {
    /// `image_id` names the exact guest program whose proofs are accepted.
    pub fn __constructor(env: Env, verifier: Address, image_id: BytesN<32>) {
        let storage = env.storage().instance();
        storage.set(&Key::Verifier, &verifier);
        storage.set(&Key::ImageId, &image_id);
        storage.set(&Key::Count, &0u32);
    }

    /// Locks the reward and stores the suite. Returns the bounty ID.
    pub fn post(env: Env, client: Address, terms: Terms, suite: Bytes) -> Result<u32, Error> {
        client.require_auth();
        let now = env.ledger().timestamp();
        let open_for = terms.deadline.saturating_sub(now);
        ensure(terms.reward > 0, Error::BadReward)?;
        ensure((MIN_OPEN_SECONDS..=MAX_OPEN_SECONDS).contains(&open_for), Error::BadDeadline)?;
        ensure((1..=MAX_SUITE).contains(&suite.len()), Error::BadSuite)?;
        ensure(
            (1..=MAX_CASES).contains(&terms.cases) && (1..=MAX_FUEL).contains(&terms.fuel_per_case),
            Error::BadLimits,
        )?;
        ensure((1..=MAX_TITLE).contains(&terms.title.len()), Error::BadTitle)?;

        let id: u32 = env.storage().instance().get(&Key::Count).unwrap();
        env.storage().instance().set(&Key::Count, &(id + 1));
        env.storage().instance().extend_ttl(INSTANCE_TTL / 2, INSTANCE_TTL);

        let reward = terms.reward;
        let token = TokenClient::new(&env, &terms.token);
        let bounty = Bounty {
            client: client.clone(),
            suite_hash: env.crypto().sha256(&suite).into(),
            terms,
            status: Status::Open,
            solver: None,
        };
        save(&env, &Key::Bounty(id), &bounty);
        save(&env, &Key::Suite(id), &suite);
        // A token that takes a fee on transfer would leave other bounties short.
        let contract = env.current_contract_address();
        let before = token.balance(&contract);
        token.transfer(&client, &contract, &reward);
        ensure(token.balance(&contract) - before == reward, Error::BadReward)?;
        Posted { id, client, reward }.publish(&env);
        Ok(id)
    }

    /// Fixes the solver's solution, then draws the seed for its test cases.
    /// Committing again replaces the earlier attempt and draws a new seed.
    pub fn commit(
        env: Env,
        id: u32,
        solver: Address,
        commitment: BytesN<32>,
    ) -> Result<BytesN<32>, Error> {
        solver.require_auth();
        open_bounty(&env, id)?;
        let seed: BytesN<32> = env.prng().gen();
        let attempt = Attempt { commitment, seed: seed.clone() };
        save(&env, &Key::Attempt(id, solver.clone()), &attempt);
        Committed { id, solver, seed: seed.clone() }.publish(&env);
        Ok(seed)
    }

    /// Pays the solver if `seal` proves that the committed solution passes and
    /// that `delivery` is that solution, sealed to the client.
    ///
    /// Anyone may send this call: the reward only ever goes to `solver`.
    pub fn claim(
        env: Env,
        id: u32,
        solver: Address,
        delivery: Bytes,
        seal: Bytes,
    ) -> Result<(), Error> {
        let mut bounty = open_bounty(&env, id)?;
        ensure((1..=MAX_DELIVERY).contains(&delivery.len()), Error::BadDelivery)?;
        let attempt = Self::attempt(env.clone(), id, solver.clone()).ok_or(Error::NotCommitted)?;

        let journal = journal(&env, &bounty, &attempt, &delivery);
        let journal_digest = env.crypto().sha256(&journal).into();
        let config = env.storage().instance();
        let verifier: Address = config.get(&Key::Verifier).unwrap();
        let image_id: BytesN<32> = config.get(&Key::ImageId).unwrap();
        let proof =
            VerifierClient::new(&env, &verifier).try_verify(&seal, &image_id, &journal_digest);
        ensure(proof == Ok(Ok(())), Error::BadProof)?;

        bounty.status = Status::Paid;
        bounty.solver = Some(solver.clone());
        save(&env, &Key::Bounty(id), &bounty);
        save(&env, &Key::Delivery(id), &delivery);
        pay(&env, &bounty.terms, &solver);
        Paid { id, solver, reward: bounty.terms.reward }.publish(&env);
        Ok(())
    }

    /// Returns an unclaimed reward to the client after the deadline. Anyone may call it.
    pub fn refund(env: Env, id: u32) -> Result<(), Error> {
        let mut bounty = Self::bounty(env.clone(), id)?;
        ensure(bounty.status == Status::Open, Error::NotOpen)?;
        let expired = env.ledger().timestamp() > bounty.terms.deadline;
        ensure(expired, Error::DeadlineNotReached)?;
        bounty.status = Status::Refunded;
        save(&env, &Key::Bounty(id), &bounty);
        pay(&env, &bounty.terms, &bounty.client);
        Refunded { id }.publish(&env);
        Ok(())
    }

    pub fn bounty(env: Env, id: u32) -> Result<Bounty, Error> {
        env.storage().persistent().get(&Key::Bounty(id)).ok_or(Error::UnknownBounty)
    }

    pub fn suite(env: Env, id: u32) -> Option<Bytes> {
        env.storage().persistent().get(&Key::Suite(id))
    }

    pub fn attempt(env: Env, id: u32, solver: Address) -> Option<Attempt> {
        env.storage().persistent().get(&Key::Attempt(id, solver))
    }

    /// The sealed solution. Only the client's key opens it.
    pub fn delivery(env: Env, id: u32) -> Option<Bytes> {
        env.storage().persistent().get(&Key::Delivery(id))
    }

    /// Number of bounties ever posted. IDs run from 0 to `count - 1`.
    pub fn count(env: Env) -> u32 {
        env.storage().instance().get(&Key::Count).unwrap()
    }

    pub fn verifier(env: Env) -> Address {
        env.storage().instance().get(&Key::Verifier).unwrap()
    }

    pub fn image_id(env: Env) -> BytesN<32> {
        env.storage().instance().get(&Key::ImageId).unwrap()
    }
}

fn ensure(ok: bool, error: Error) -> Result<(), Error> {
    ok.then_some(()).ok_or(error)
}

fn open_bounty(env: &Env, id: u32) -> Result<Bounty, Error> {
    let bounty = Greenlight::bounty(env.clone(), id)?;
    ensure(bounty.status == Status::Open, Error::NotOpen)?;
    ensure(env.ledger().timestamp() <= bounty.terms.deadline, Error::DeadlinePassed)?;
    Ok(bounty)
}

fn save<V: IntoVal<Env, Val>>(env: &Env, key: &Key, value: &V) {
    let storage = env.storage().persistent();
    storage.set(key, value);
    storage.extend_ttl(key, ENTRY_TTL / 2, ENTRY_TTL);
}

fn pay(env: &Env, terms: &Terms, to: &Address) {
    TokenClient::new(env, &terms.token).transfer(
        &env.current_contract_address(),
        to,
        &terms.reward,
    );
}

/// The statement a proof must make. Same layout as `greenlight_core::Journal`.
fn journal(env: &Env, bounty: &Bounty, attempt: &Attempt, delivery: &Bytes) -> Bytes {
    let delivery_hash: BytesN<32> = env.crypto().sha256(delivery).into();
    let mut out = Bytes::new(env);
    for hash in [
        &bounty.suite_hash,
        &attempt.commitment,
        &attempt.seed,
        &bounty.terms.client_key,
        &delivery_hash,
    ] {
        out.append(hash.as_ref());
    }
    out.extend_from_array(&bounty.terms.cases.to_be_bytes());
    out.extend_from_array(&bounty.terms.fuel_per_case.to_be_bytes());
    out
}
