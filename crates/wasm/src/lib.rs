//! Browser and Node bindings, so the app runs the same suite code as the prover.
use greenlight_core::{Hash, SuiteError};
use wasm_bindgen::prelude::*;

fn hash(bytes: &[u8]) -> Result<Hash, JsError> {
    bytes.try_into().map_err(|_| JsError::new("expected 32 bytes"))
}

fn explain(error: SuiteError) -> JsError {
    JsError::new(&match error {
        SuiteError::BadSuite => "The suite is not a valid Greenlight suite".into(),
        SuiteError::BadSolution => "The solution is not a valid Greenlight module".into(),
        SuiteError::SolutionTooLarge => "The solution is larger than 16 KiB".into(),
        SuiteError::BadLimits => "The number of cases or the fuel limit is out of range".into(),
        SuiteError::Crashed { case } => format!("Case {} crashed or ran out of fuel", case + 1),
        SuiteError::Rejected { case } => format!("Case {} gave a wrong answer", case + 1),
    })
}

/// Returns the most fuel any single case used, or throws with the reason it failed.
#[wasm_bindgen(js_name = runSuite)]
pub fn run_suite(
    suite: &[u8],
    solution: &[u8],
    seed: &[u8],
    cases: u32,
    fuel_per_case: u64,
) -> Result<u64, JsError> {
    greenlight_core::run_suite(suite, solution, &hash(seed)?, cases, fuel_per_case)
        .map(|report| report.max_fuel)
        .map_err(explain)
}

#[wasm_bindgen(js_name = publicKey)]
pub fn public_key(secret: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(greenlight_core::public_key(&hash(secret)?).to_vec())
}

#[wasm_bindgen]
pub fn commitment(salt: &[u8], solution: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(greenlight_core::commitment(&hash(salt)?, solution).to_vec())
}

/// Returns the solution sealed in a delivery.
#[wasm_bindgen]
pub fn open(client_secret: &[u8], delivery: &[u8]) -> Result<Vec<u8>, JsError> {
    greenlight_core::open(&hash(client_secret)?, delivery)
        .map(|(_, solution)| solution)
        .ok_or_else(|| JsError::new("This key does not open the delivery"))
}
