use greenlight_core::*;

const SPLIT: &[u8] = include_bytes!("../../../examples/wasm/payout_split_suite.wasm");
const SPLIT_OK: &[u8] = include_bytes!("../../../examples/wasm/payout_split_solution.wasm");
const SPLIT_WRONG: &[u8] = include_bytes!("../../../examples/wasm/payout_split_wrong.wasm");
const SORT: &[u8] = include_bytes!("../../../examples/wasm/sort_suite.wasm");
const SORT_OK: &[u8] = include_bytes!("../../../examples/wasm/sort_solution.wasm");
const FUEL: u64 = 1_000_000;

#[test]
fn good_solutions_pass_on_many_seeds() {
    for seed in 0..50 {
        run_suite(SPLIT, SPLIT_OK, &[seed; 32], 64, FUEL).unwrap();
        run_suite(SORT, SORT_OK, &[seed; 32], 16, FUEL).unwrap();
    }
}

#[test]
fn losing_dust_is_rejected() {
    assert_eq!(
        run_suite(SPLIT, SPLIT_WRONG, &[1; 32], 16, FUEL),
        Err(SuiteError::Rejected { case: 1 })
    );
}

#[test]
fn a_solution_for_another_bounty_fails() {
    assert!(run_suite(SPLIT, SORT_OK, &[1; 32], 16, FUEL).is_err());
}

#[test]
fn the_fuel_limit_is_enforced() {
    let used = run_suite(SORT, SORT_OK, &[1; 32], 16, FUEL).unwrap().max_fuel;
    assert!(run_suite(SORT, SORT_OK, &[1; 32], 16, used).is_ok());
    assert!(matches!(
        run_suite(SORT, SORT_OK, &[1; 32], 16, used - 1),
        Err(SuiteError::Crashed { .. })
    ));
}

#[test]
fn malformed_modules_and_counts_are_reported() {
    assert_eq!(run_suite(b"nope", SORT_OK, &[0; 32], 1, FUEL), Err(SuiteError::BadSuite));
    assert_eq!(run_suite(SORT, b"nope", &[0; 32], 1, FUEL), Err(SuiteError::BadSolution));
    assert_eq!(run_suite(SORT, SORT_OK, &[0; 32], 0, FUEL), Err(SuiteError::BadCaseCount));
    assert_eq!(
        run_suite(SORT, SORT_OK, &[0; 32], MAX_CASES + 1, FUEL),
        Err(SuiteError::BadCaseCount)
    );
}

#[test]
fn only_the_client_can_open_a_delivery() {
    let client = [7; 32];
    let outcome = execute(&Job {
        spec: SPLIT,
        solution: SPLIT_OK,
        salt: [1; 32],
        seed: [2; 32],
        client_key: public_key(&client),
        ephemeral_secret: [3; 32],
        cases: 8,
        fuel_per_case: FUEL,
    })
    .unwrap();
    let (salt, solution) = open(&client, &outcome.delivery).unwrap();
    assert_eq!(solution, SPLIT_OK);
    assert_eq!(commitment(&salt, &solution), outcome.journal.commitment);
    assert_eq!(outcome.journal.to_bytes().len(), Journal::LEN);

    assert!(open(&[8; 32], &outcome.delivery).is_none());
    let mut tampered = outcome.delivery.clone();
    *tampered.last_mut().unwrap() ^= 1;
    assert!(open(&client, &tampered).is_none());
    assert!(open(&client, &[0; 10]).is_none());
}
