//! Runs `claim` against the real verifier contract with a real proof, made by
//! `.github/workflows/prove-fixture.yml` from `fixtures/job.json`.
extern crate std;

use super::*;
use greenlight_core as gl;
use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
};

mod verifier {
    soroban_sdk::contractimport!(file = "../verifier/groth16_verifier.wasm");
}

const SUITE: &[u8] = include_bytes!("../../../examples/wasm/payout_split_suite.wasm");
const SOLUTION: &[u8] = include_bytes!("../../../examples/wasm/payout_split_solution.wasm");
const DELIVERY: &[u8] = include_bytes!("../../../fixtures/delivery.bin");
const SEAL: &[u8] = include_bytes!("../../../fixtures/seal.bin");
/// The `greenlight image-id` that the deployed contracts pin.
const IMAGE_ID: [u8; 32] =
    hex_literal::hex!("e5e0ff5a6bb262a8bbb205e327e31f5607c5ff18a82f1bb896ddf53aaadcdcdd");
// The values in fixtures/job.json.
const SALT: [u8; 32] = [0x11; 32];
const SEED: [u8; 32] = [0x22; 32];
const CLIENT_KEY: [u8; 32] =
    hex_literal::hex!("ce8d3ad1ccb633ec7b70c17814a5c76ecd029685050d344745ba05870e587d59");

fn setup(env: &Env, seed: [u8; 32]) -> (GreenlightClient<'_>, TokenClient<'_>, Address) {
    env.mock_all_auths();
    let asset = env.register_stellar_asset_contract_v2(Address::generate(env)).address();
    let (client, solver) = (Address::generate(env), Address::generate(env));
    StellarAssetClient::new(env, &asset).mint(&client, &100);
    let verifier = env.register(verifier::WASM, ());
    let app = env.register(Greenlight, (verifier, BytesN::from_array(env, &IMAGE_ID)));
    let greenlight = GreenlightClient::new(env, &app);
    let terms = Terms {
        title: String::from_str(env, "Split"),
        token: asset.clone(),
        reward: 100,
        deadline: env.ledger().timestamp() + MIN_OPEN_SECONDS,
        client_key: BytesN::from_array(env, &CLIENT_KEY),
        cases: 16,
        fuel_per_case: 1_000_000,
    };
    greenlight.post(&client, &terms, &Bytes::from_slice(env, SUITE));
    // The proof was made for a fixed seed, so put that seed in storage.
    let commitment = BytesN::from_array(env, &gl::commitment(&SALT, SOLUTION));
    let attempt = Attempt { commitment, seed: BytesN::from_array(env, &seed) };
    env.as_contract(&app, || save(env, &Key::Attempt(0, solver.clone()), &attempt));
    (greenlight, TokenClient::new(env, &asset), solver)
}

#[test]
fn the_real_verifier_accepts_the_real_proof() {
    let env = Env::default();
    let (app, token, solver) = setup(&env, SEED);
    app.claim(&0, &solver, &Bytes::from_slice(&env, DELIVERY), &Bytes::from_slice(&env, SEAL));
    assert_eq!(token.balance(&solver), 100);
}

#[test]
fn the_real_verifier_rejects_everything_else() {
    let env = Env::default();
    let (app, token, solver) = setup(&env, SEED);
    let claim = |delivery: &[u8], seal: &[u8]| {
        let (delivery, seal) = (Bytes::from_slice(&env, delivery), Bytes::from_slice(&env, seal));
        app.try_claim(&0, &solver, &delivery, &seal)
    };
    let bad = Err(Ok(Error::BadProof));
    // One flipped byte: in the selector, in each proof point, in the delivery.
    for at in [0, 10, 100, 230] {
        let mut seal = SEAL.to_vec();
        seal[at] ^= 1;
        assert_eq!(claim(DELIVERY, &seal), bad);
    }
    let mut delivery = DELIVERY.to_vec();
    delivery[50] ^= 1;
    assert_eq!(claim(&delivery, SEAL), bad);
    assert_eq!(claim(DELIVERY, &[]), bad);
    assert_eq!(claim(DELIVERY, &SEAL[..100]), bad);
    assert_eq!(token.balance(&solver), 0);

    let other = Env::default();
    let (app, _, solver) = setup(&other, [0x23; 32]);
    let (delivery, seal) = (Bytes::from_slice(&other, DELIVERY), Bytes::from_slice(&other, SEAL));
    assert_eq!(app.try_claim(&0, &solver, &delivery, &seal), bad);
}

#[test]
fn the_verifier_has_the_risc_zero_3_2_0_parameters() {
    let env = Env::default();
    let client = verifier::Client::new(&env, &env.register(verifier::WASM, ()));
    assert_eq!(client.selector().to_array(), [0x2f, 0x34, 0xb7, 0x62]);
}
