use greenlight_core::*;

fn wat(text: &str) -> Vec<u8> {
    wat::parse_str(text).unwrap()
}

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
    assert_eq!(run_suite(SORT, SORT_OK, &[0; 32], 0, FUEL), Err(SuiteError::BadLimits));
    assert_eq!(run_suite(SORT, SORT_OK, &[0; 32], MAX_CASES + 1, FUEL), Err(SuiteError::BadLimits));
}

#[test]
fn an_oversized_output_cannot_overwrite_the_suite() {
    // Claims 20 KiB of output: readable from its own memory, too big for the
    // suite's 16 KiB buffer.
    let flood = wat(r#"(module (memory (export "memory") 2)
        (func (export "buffer") (result i64) (i64.const 65536))
        (func (export "solve") (param i32) (result i64) (i64.const 20480)))"#);
    assert_eq!(run_suite(SORT, &flood, &[1; 32], 4, FUEL), Err(SuiteError::Rejected { case: 0 }));
}

#[test]
fn hostile_modules_fail_cleanly() {
    let module = |body: &str| {
        wat(&format!(
            r#"(module (memory (export "memory") 1)
            (func (export "buffer") (result i64) (i64.const 65536)) {body})"#
        ))
    };
    let solve =
        |body: &str| module(&format!(r#"(func (export "solve") (param i32) (result i64) {body})"#));
    let run = |wasm: &[u8]| run_suite(SORT, wasm, &[1; 32], 4, FUEL).unwrap_err();
    let crashed = SuiteError::Crashed { case: 0 };
    assert_eq!(run(&solve("(loop (br 0)) (i64.const 0)")), crashed);
    assert_eq!(run(&solve("unreachable")), crashed);
    // Points outside its own memory, or returns more than one value may hold.
    assert_eq!(run(&solve("(i64.const 0xffffffff00000010)")), crashed);
    assert_eq!(run(&solve("(i64.const 0xffffffff)")), crashed);
    // Needs an import, or exports nothing useful.
    assert_eq!(run(&wat(r#"(module (import "env" "f" (func)))"#)), SuiteError::BadSolution);
    assert_eq!(run(&module("")), SuiteError::BadSolution);
    // Asks for more memory than the sandbox allows.
    assert_eq!(run(&wat(r#"(module (memory (export "memory") 1000))"#)), SuiteError::BadSolution);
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
