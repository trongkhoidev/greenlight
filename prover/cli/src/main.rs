//! `greenlight`: run a suite locally, prove a pass, and wrap the proof for Stellar.
use anyhow::{anyhow, ensure, Context, Result};
use clap::Parser;
use greenlight_core::{execute, run_suite, Hash, Job};
use risc0_zkvm::{
    compute_image_id, default_executor, default_prover, ExecutorEnv, ProverOpts, Receipt,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Instant,
};

/// Built by `.github/workflows/guest.yml`; the contract pins its image ID.
const GUEST: &[u8] = include_bytes!("../../greenlight-guest.bin");

#[derive(Parser)]
#[command(version, about)]
enum Command {
    /// Run a suite against a solution natively, with random seeds
    Test {
        suite: PathBuf,
        solution: PathBuf,
        #[arg(long, default_value_t = 16)]
        cases: u32,
        #[arg(long, default_value_t = 1_000_000)]
        fuel: u64,
        /// How many random seeds to try
        #[arg(long, default_value_t = 20)]
        seeds: u32,
    },
    /// Count the zkVM cycles a job needs, without proving it
    Estimate { job: PathBuf },
    /// Prove a job; the solution stays on this machine
    Prove {
        job: PathBuf,
        /// Where to write receipt.bin and delivery.bin
        #[arg(long, default_value = ".")]
        out: PathBuf,
    },
    /// Turn receipt.bin into the seal Stellar verifies (x86-64 Linux with Docker)
    Wrap { receipt: PathBuf, seal: PathBuf },
    /// Check that a receipt is a valid proof from the Greenlight guest
    Verify { receipt: PathBuf },
    /// Print the guest image ID that the contract must pin
    ImageId,
}

/// One claimed bounty. Paths are relative to the job file.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobFile {
    suite: PathBuf,
    solution: PathBuf,
    #[serde(with = "hex")]
    salt: Hash,
    #[serde(with = "hex")]
    seed: Hash,
    #[serde(with = "hex")]
    client_key: Hash,
    cases: u32,
    fuel_per_case: u64,
}

fn random() -> Result<Hash> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow!("no randomness: {e}"))?;
    Ok(bytes)
}

fn read(path: &Path) -> Result<Vec<u8>> {
    fs::read(path).with_context(|| format!("cannot read {}", path.display()))
}

fn image_id() -> Result<risc0_zkvm::Digest> {
    compute_image_id(GUEST)
}

/// A job ready for the guest, with the results the guest must reproduce.
struct Prepared {
    input: Vec<u8>,
    delivery: Vec<u8>,
    journal: Vec<u8>,
}

/// Runs the job natively first: a failing solution is reported in milliseconds.
fn prepare(path: &Path) -> Result<Prepared> {
    let job: JobFile = serde_json::from_slice(&read(path)?)?;
    let dir = path.parent().unwrap_or(Path::new("."));
    let (spec, solution) = (read(&dir.join(&job.suite))?, read(&dir.join(&job.solution))?);
    let ephemeral_secret = random()?;
    let outcome = execute(&Job {
        spec: &spec,
        solution: &solution,
        salt: job.salt,
        seed: job.seed,
        client_key: job.client_key,
        ephemeral_secret,
        cases: job.cases,
        fuel_per_case: job.fuel_per_case,
    })
    .map_err(|e| anyhow!("the solution does not pass: {e:?}"))?;

    // Mirrors the reads in prover/guest/src/main.rs.
    let mut input = [job.salt, job.seed, job.client_key, ephemeral_secret].concat();
    let limits = [job.cases, (job.fuel_per_case >> 32) as u32, job.fuel_per_case as u32];
    limits.iter().for_each(|n| input.extend(n.to_le_bytes()));
    for bytes in [&spec, &solution] {
        input.extend((bytes.len() as u32).to_le_bytes());
        input.extend(bytes);
    }
    Ok(Prepared { input, delivery: outcome.delivery, journal: outcome.journal.to_bytes() })
}

fn guest_env(input: &[u8]) -> Result<ExecutorEnv<'_>> {
    ExecutorEnv::builder().write_slice(input).build()
}

fn load_receipt(path: &Path) -> Result<Receipt> {
    let receipt: Receipt = bincode::deserialize(&read(path)?).context("not a receipt")?;
    receipt.verify(image_id()?).context("the receipt does not verify")?;
    Ok(receipt)
}

fn main() -> Result<()> {
    match Command::parse() {
        Command::Test { suite, solution, cases, fuel, seeds } => {
            let (suite, solution) = (read(&suite)?, read(&solution)?);
            let mut max_fuel = 0;
            for _ in 0..seeds {
                let report = run_suite(&suite, &solution, &random()?, cases, fuel)
                    .map_err(|e| anyhow!("the solution does not pass: {e:?}"))?;
                max_fuel = max_fuel.max(report.max_fuel);
            }
            println!(
                "passed {seeds} seeds x {cases} cases, at most {max_fuel} of {fuel} fuel per case"
            );
        }
        Command::Estimate { job } => {
            let job = prepare(&job)?;
            let info = default_executor().execute(guest_env(&job.input)?, GUEST)?;
            ensure!(info.journal.bytes == job.journal, "guest and native runs disagree");
            println!("{} cycles in {} segments", info.cycles(), info.segments.len());
        }
        Command::Prove { job, out } => {
            let job = prepare(&job)?;
            let started = Instant::now();
            let receipt = default_prover()
                .prove_with_opts(guest_env(&job.input)?, GUEST, &ProverOpts::succinct())?
                .receipt;
            receipt.verify(image_id()?)?;
            ensure!(receipt.journal.bytes == job.journal, "guest and native runs disagree");
            fs::create_dir_all(&out)?;
            fs::write(out.join("receipt.bin"), bincode::serialize(&receipt)?)?;
            fs::write(out.join("delivery.bin"), &job.delivery)?;
            println!("proved in {:.0?}", started.elapsed());
        }
        Command::Wrap { receipt, seal } => {
            let receipt = load_receipt(&receipt)?;
            let started = Instant::now();
            let wrapped = default_prover().compress(&ProverOpts::groth16(), &receipt)?;
            wrapped.verify(image_id()?)?;
            let proof = wrapped.inner.groth16()?;
            // The verifier contract expects its 4-byte selector before the proof.
            let selector = &proof.verifier_parameters.as_bytes()[..4];
            fs::write(seal, [selector, &proof.seal].concat())?;
            println!("wrapped in {:.0?}", started.elapsed());
        }
        Command::Verify { receipt } => {
            load_receipt(&receipt)?;
            println!("valid");
        }
        Command::ImageId => println!("{}", image_id()?),
    }
    Ok(())
}
