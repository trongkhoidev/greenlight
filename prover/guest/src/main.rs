//! Proves: "I know a module that opens this commitment, passes this suite on this
//! seed, and is exactly what this delivery decrypts to for the client."
//!
//! The solution, the salt and the ephemeral secret never reach the journal.
use greenlight_core::{execute, Hash, Job};
use risc0_zkvm::guest::env;

fn read_hash() -> Hash {
    let mut hash = [0; 32];
    env::read_slice(&mut hash);
    hash
}

fn read_bytes() -> Vec<u8> {
    let mut len = [0u32];
    env::read_slice(&mut len);
    let mut bytes = vec![0; len[0] as usize];
    env::read_slice(&mut bytes);
    bytes
}

fn main() {
    let [salt, seed, client_key, ephemeral_secret] = [(); 4].map(|()| read_hash());
    let mut limits = [0u32; 3];
    env::read_slice(&mut limits);
    let (spec, solution) = (read_bytes(), read_bytes());

    let outcome = execute(&Job {
        spec: &spec,
        solution: &solution,
        salt,
        seed,
        client_key,
        ephemeral_secret,
        cases: limits[0],
        fuel_per_case: (limits[1] as u64) << 32 | limits[2] as u64,
    })
    .expect("the solution does not pass the suite");
    env::commit_slice(&outcome.journal.to_bytes());
}
