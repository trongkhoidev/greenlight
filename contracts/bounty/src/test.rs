extern crate std;

use super::*;
use greenlight_core as gl;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
};

const IMAGE_ID: [u8; 32] = [9; 32];
const START: u64 = 1_800_000_000;
const REWARD: i128 = 500;
const CLIENT_SECRET: [u8; 32] = [7; 32];
const SUITE: &[u8] = include_bytes!("../../../examples/wasm/payout_split_suite.wasm");
const SOLUTION: &[u8] = include_bytes!("../../../examples/wasm/payout_split_solution.wasm");

/// Accepts exactly one seal per statement: `image_id || journal digest`.
#[contract]
struct StatementVerifier;

#[contractimpl]
impl StatementVerifier {
    pub fn verify(_env: Env, seal: Bytes, image_id: BytesN<32>, journal: BytesN<32>) {
        let mut expected = Bytes::from(image_id);
        expected.append(&journal.into());
        if seal != expected {
            panic!("bad proof");
        }
    }
}

/// Keeps 1% of every transfer.
#[contract]
struct FeeToken;

#[contractimpl]
impl FeeToken {
    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage().instance().get(&id).unwrap_or(0)
    }
    pub fn transfer(env: Env, _from: Address, to: Address, amount: i128) {
        env.storage().instance().set(&to, &(amount * 99 / 100));
    }
}

struct Setup {
    env: Env,
    app: GreenlightClient<'static>,
    token: TokenClient<'static>,
    client: Address,
    solver: Address,
}

impl Setup {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(START);
        let verifier = env.register(StatementVerifier, ());
        let image_id = BytesN::from_array(&env, &IMAGE_ID);
        let app = env.register(Greenlight, (verifier, image_id));
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let client = Address::generate(&env);
        StellarAssetClient::new(&env, &asset.address()).mint(&client, &1_000);
        Self {
            app: GreenlightClient::new(&env, &app),
            token: TokenClient::new(&env, &asset.address()),
            solver: Address::generate(&env),
            client,
            env,
        }
    }

    fn terms(&self) -> Terms {
        Terms {
            title: String::from_str(&self.env, "Split a payout"),
            token: self.token.address.clone(),
            reward: REWARD,
            deadline: START + 7 * 24 * 60 * 60,
            client_key: BytesN::from_array(&self.env, &gl::public_key(&CLIENT_SECRET)),
            cases: 4,
            fuel_per_case: 1_000_000,
        }
    }

    fn post(&self) -> u32 {
        self.app.post(&self.client, &self.terms(), &Bytes::from_slice(&self.env, SUITE))
    }

    fn post_error(&self, terms: Terms, suite: &[u8]) -> Error {
        let suite = Bytes::from_slice(&self.env, suite);
        self.app.try_post(&self.client, &terms, &suite).unwrap_err().unwrap()
    }

    /// Runs the real guest logic for the seed the contract drew.
    fn solve(&self, id: u32, solver: &Address) -> (Bytes, Bytes) {
        let salt = [1; 32];
        let commitment = BytesN::from_array(&self.env, &gl::commitment(&salt, SOLUTION));
        let seed = self.app.commit(&id, solver, &commitment);
        let terms = self.app.bounty(&id).terms;
        let outcome = gl::execute(&gl::Job {
            spec: SUITE,
            solution: SOLUTION,
            salt,
            seed: seed.to_array(),
            client_key: terms.client_key.to_array(),
            ephemeral_secret: [3; 32],
            cases: terms.cases,
            fuel_per_case: terms.fuel_per_case,
        })
        .unwrap();
        let digest = gl::sha256(&[&outcome.journal.to_bytes()]);
        let seal = [IMAGE_ID, digest].concat();
        (Bytes::from_slice(&self.env, &outcome.delivery), Bytes::from_slice(&self.env, &seal))
    }

    fn balances(&self) -> (i128, i128, i128) {
        let of = |who: &Address| self.token.balance(who);
        (of(&self.client), of(&self.solver), of(&self.app.address))
    }
}

#[test]
fn a_valid_proof_pays_the_solver_and_delivers_the_code() {
    let t = Setup::new();
    let id = t.post();
    assert_eq!(t.balances(), (500, 0, 500));
    assert_eq!(t.app.suite(&id).unwrap(), Bytes::from_slice(&t.env, SUITE));

    let (delivery, seal) = t.solve(id, &t.solver);
    t.app.claim(&id, &t.solver, &delivery, &seal);
    assert_eq!(t.balances(), (500, 500, 0));

    let bounty = t.app.bounty(&id);
    assert_eq!((bounty.status, bounty.solver), (Status::Paid, Some(t.solver.clone())));
    let stored: std::vec::Vec<u8> = t.app.delivery(&id).unwrap().iter().collect();
    assert_eq!(gl::open(&CLIENT_SECRET, &stored).unwrap().1, SOLUTION);
}

#[test]
fn a_bounty_pays_once() {
    let t = Setup::new();
    let id = t.post();
    t.post(); // A second escrow in the same contract must stay untouched.
    let other = Address::generate(&t.env);
    let (delivery, seal) = t.solve(id, &t.solver);
    let (late_delivery, late_seal) = t.solve(id, &other);
    t.app.claim(&id, &t.solver, &delivery, &seal);

    let again = t.app.try_claim(&id, &t.solver, &delivery, &seal);
    assert_eq!(again, Err(Ok(Error::NotOpen)));
    let late = t.app.try_claim(&id, &other, &late_delivery, &late_seal);
    assert_eq!(late, Err(Ok(Error::NotOpen)));
    let commit = t.app.try_commit(&id, &other, &BytesN::from_array(&t.env, &[0; 32]));
    assert_eq!(commit, Err(Ok(Error::NotOpen)));
    t.env.ledger().set_timestamp(t.terms().deadline + 1);
    assert_eq!(t.app.try_refund(&id), Err(Ok(Error::NotOpen)));
    assert_eq!(t.balances(), (0, 500, 500));
}

#[test]
fn a_copied_proof_is_useless_to_anyone_else() {
    let t = Setup::new();
    let id = t.post();
    let (delivery, seal) = t.solve(id, &t.solver);
    let thief = Address::generate(&t.env);
    let claim = || t.app.try_claim(&id, &thief, &delivery, &seal);
    assert_eq!(claim(), Err(Ok(Error::NotCommitted)));
    // Reusing the public commitment draws a different seed.
    let commitment = t.app.attempt(&id, &t.solver).unwrap().commitment;
    t.app.commit(&id, &thief, &commitment);
    assert_eq!(claim(), Err(Ok(Error::BadProof)));
    // The same proof does not fit another bounty with identical terms either.
    let twin = t.post();
    t.app.commit(&twin, &t.solver, &commitment);
    assert_eq!(t.app.try_claim(&twin, &t.solver, &delivery, &seal), Err(Ok(Error::BadProof)));
    assert_eq!(t.balances(), (0, 0, 1_000));
}

#[test]
fn changing_the_delivery_or_committing_again_voids_the_proof() {
    let t = Setup::new();
    let id = t.post();
    let (delivery, seal) = t.solve(id, &t.solver);
    let mut tampered = delivery.clone();
    tampered.set(40, tampered.get(40).unwrap() ^ 1);
    assert_eq!(t.app.try_claim(&id, &t.solver, &tampered, &seal), Err(Ok(Error::BadProof)));

    let old_seed = t.app.attempt(&id, &t.solver).unwrap().seed;
    let (new_delivery, new_seal) = t.solve(id, &t.solver);
    assert_ne!(t.app.attempt(&id, &t.solver).unwrap().seed, old_seed);
    assert_eq!(t.app.try_claim(&id, &t.solver, &delivery, &seal), Err(Ok(Error::BadProof)));
    t.app.claim(&id, &t.solver, &new_delivery, &new_seal);
}

#[test]
fn delivery_size_is_bounded() {
    let t = Setup::new();
    let id = t.post();
    let (_, seal) = t.solve(id, &t.solver);
    for len in [0, MAX_DELIVERY as usize + 1] {
        let delivery = Bytes::from_slice(&t.env, &std::vec![0; len]);
        let result = t.app.try_claim(&id, &t.solver, &delivery, &seal);
        assert_eq!(result, Err(Ok(Error::BadDelivery)));
    }
    assert_eq!((MAX_CASES, MAX_FUEL), (gl::MAX_CASES, gl::MAX_FUEL));
    let sealed = gl::seal(&[9; 32], &[3; 32], &[1; 32], &[0; gl::MAX_SOLUTION]).unwrap();
    assert_eq!(sealed.len(), MAX_DELIVERY as usize);
}

#[test]
fn the_deadline_splits_claims_from_refunds() {
    let t = Setup::new();
    let id = t.post();
    let (delivery, seal) = t.solve(id, &t.solver);
    let deadline = t.terms().deadline;

    t.env.ledger().set_timestamp(deadline);
    assert_eq!(t.app.try_refund(&id), Err(Ok(Error::DeadlineNotReached)));

    t.env.ledger().set_timestamp(deadline + 1);
    let claim = t.app.try_claim(&id, &t.solver, &delivery, &seal);
    assert_eq!(claim, Err(Ok(Error::DeadlinePassed)));
    t.app.refund(&id);
    assert_eq!(t.app.bounty(&id).status, Status::Refunded);
    assert_eq!(t.balances(), (1_000, 0, 0));
    assert_eq!(t.app.try_refund(&id), Err(Ok(Error::NotOpen)));
}

#[test]
fn a_claim_at_the_exact_deadline_is_accepted() {
    let t = Setup::new();
    let id = t.post();
    let (delivery, seal) = t.solve(id, &t.solver);
    t.env.ledger().set_timestamp(t.terms().deadline);
    t.app.claim(&id, &t.solver, &delivery, &seal);
    assert_eq!(t.balances(), (500, 500, 0));
}

#[test]
fn bad_terms_are_rejected() {
    let t = Setup::new();
    let edit = |change: fn(&mut Terms)| {
        let mut terms = t.terms();
        change(&mut terms);
        t.post_error(terms, SUITE)
    };
    assert_eq!(edit(|x| x.reward = 0), Error::BadReward);
    assert_eq!(edit(|x| x.reward = -1), Error::BadReward);
    assert_eq!(edit(|x| x.deadline = START - 1), Error::BadDeadline);
    assert_eq!(edit(|x| x.deadline = START + MIN_OPEN_SECONDS - 1), Error::BadDeadline);
    assert_eq!(edit(|x| x.deadline = START + MAX_OPEN_SECONDS + 1), Error::BadDeadline);
    assert_eq!(edit(|x| x.cases = 0), Error::BadLimits);
    assert_eq!(edit(|x| x.cases = MAX_CASES + 1), Error::BadLimits);
    assert_eq!(edit(|x| x.fuel_per_case = 0), Error::BadLimits);
    assert_eq!(edit(|x| x.fuel_per_case = MAX_FUEL + 1), Error::BadLimits);
    assert_eq!(edit(|x| x.title = String::from_str(x.title.env(), "")), Error::BadTitle);
    assert_eq!(t.post_error(t.terms(), &[]), Error::BadSuite);
    let huge = std::vec![0; MAX_SUITE as usize + 1];
    assert_eq!(t.post_error(t.terms(), &huge), Error::BadSuite);
    assert_eq!((t.app.count(), t.balances()), (0, (1_000, 0, 0)));
}

#[test]
fn a_token_that_takes_a_fee_is_refused() {
    let t = Setup::new();
    let mut terms = t.terms();
    terms.token = t.env.register(FeeToken, ());
    assert_eq!(t.post_error(terms, SUITE), Error::BadReward);
}

#[test]
fn an_underfunded_client_cannot_post() {
    let t = Setup::new();
    let mut terms = t.terms();
    terms.reward = 1_001;
    let suite = Bytes::from_slice(&t.env, SUITE);
    assert!(t.app.try_post(&t.client, &terms, &suite).is_err());
    assert_eq!(t.app.count(), 0);
}

#[test]
fn unknown_bounties_are_reported() {
    let t = Setup::new();
    assert_eq!(t.app.try_bounty(&5), Err(Ok(Error::UnknownBounty)));
    assert_eq!(t.app.try_refund(&5), Err(Ok(Error::UnknownBounty)));
    assert!(t.app.suite(&5).is_none() && t.app.delivery(&5).is_none());
}

#[test]
fn posting_and_committing_need_the_right_signature() {
    let t = Setup::new();
    let id = t.post();
    let commitment = BytesN::from_array(&t.env, &[1; 32]);
    let suite = Bytes::from_slice(&t.env, SUITE);
    t.env.set_auths(&[]);
    assert!(t.app.try_post(&t.client, &t.terms(), &suite).is_err());
    assert!(t.app.try_commit(&id, &t.solver, &commitment).is_err());
    // A signature from someone else does not help.
    t.env.mock_auths(&[MockAuth {
        address: &t.client,
        invoke: &MockAuthInvoke {
            contract: &t.app.address,
            fn_name: "commit",
            args: (id, t.solver.clone(), commitment.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert!(t.app.try_commit(&id, &t.solver, &commitment).is_err());
}

#[test]
fn a_claim_needs_no_signature() {
    let t = Setup::new();
    let id = t.post();
    let (delivery, seal) = t.solve(id, &t.solver);
    t.env.set_auths(&[]);
    t.app.claim(&id, &t.solver, &delivery, &seal);
    // The transfer and `Paid`.
    assert_eq!(t.env.events().all().events().len(), 2);
    assert_eq!(t.balances().1, REWARD);
}
