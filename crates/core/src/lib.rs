//! Code shared by the zkVM guest, the CLI and the browser, so that all three
//! agree on what "the solution passes" means.
#![no_std]
extern crate alloc;

mod sealed;
mod suite;

pub use sealed::{open, public_key, seal, MAX_SOLUTION};
pub use suite::{run_suite, SuiteError, SuiteReport, MAX_CASES};

use alloc::vec::Vec;
use sha2::{Digest, Sha256};

pub type Hash = [u8; 32];

pub fn sha256(parts: &[&[u8]]) -> Hash {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

/// What the solver publishes before the contract draws the test seed.
pub fn commitment(salt: &Hash, solution: &[u8]) -> Hash {
    sha256(&[salt, solution])
}

/// Public statement of one proof. The contract rebuilds these bytes from its own
/// storage, so the field order here must match `contracts/bounty`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Journal {
    pub spec_hash: Hash,
    pub commitment: Hash,
    pub seed: Hash,
    pub client_key: Hash,
    pub delivery_hash: Hash,
    pub cases: u32,
    pub fuel_per_case: u64,
}

impl Journal {
    pub const LEN: usize = 32 * 5 + 4 + 8;

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(Self::LEN);
        for hash in [
            &self.spec_hash,
            &self.commitment,
            &self.seed,
            &self.client_key,
            &self.delivery_hash,
        ] {
            out.extend_from_slice(hash);
        }
        out.extend_from_slice(&self.cases.to_be_bytes());
        out.extend_from_slice(&self.fuel_per_case.to_be_bytes());
        out
    }
}

/// Everything the guest needs. Only `Journal` and the sealed delivery leave it.
pub struct Job<'a> {
    pub spec: &'a [u8],
    pub solution: &'a [u8],
    pub salt: Hash,
    pub seed: Hash,
    pub client_key: Hash,
    pub ephemeral_secret: Hash,
    pub cases: u32,
    pub fuel_per_case: u64,
}

pub struct Outcome {
    pub journal: Journal,
    pub delivery: Vec<u8>,
    pub report: SuiteReport,
}

/// Runs the suite, then seals the same bytes that passed it to the client.
pub fn execute(job: &Job) -> Result<Outcome, SuiteError> {
    let report = run_suite(job.spec, job.solution, &job.seed, job.cases, job.fuel_per_case)?;
    let delivery = seal(
        &job.client_key,
        &job.ephemeral_secret,
        &job.salt,
        job.solution,
    )
    .ok_or(SuiteError::SolutionTooLarge)?;
    Ok(Outcome {
        journal: Journal {
            spec_hash: sha256(&[job.spec]),
            commitment: commitment(&job.salt, job.solution),
            seed: job.seed,
            client_key: job.client_key,
            delivery_hash: sha256(&[&delivery]),
            cases: job.cases,
            fuel_per_case: job.fuel_per_case,
        },
        delivery,
        report,
    })
}
