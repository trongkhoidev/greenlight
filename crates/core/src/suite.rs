//! Runs a client's acceptance suite against a solver's module.
//!
//! Both modules are plain WebAssembly with no imports. Each exports `memory` and
//! `buffer() -> i32`, the address where the host writes arguments.
//!
//! * suite: `generate(case: i32) -> i64` with the 32-byte seed in the buffer,
//!   and `check(input_len: i32, output_len: i32) -> i32` with input then output
//!   in the buffer. `check` returns 1 to accept.
//! * solution: `solve(input_len: i32) -> i64`.
//!
//! An `i64` result packs `address << 32 | length`.
use crate::Hash;
use alloc::{vec, vec::Vec};
use wasmi::{
    Config, Engine, Instance, Linker, Memory, Module, Store, StoreLimits, StoreLimitsBuilder,
    TypedFunc, WasmParams, WasmResults,
};

pub const MAX_CASES: u32 = 256;
/// One value (input or output) may not exceed this many bytes.
const MAX_VALUE: usize = 64 * 1024;
const MAX_MEMORY: usize = 4 * 1024 * 1024;
/// Budget for one call into the client's own suite.
const SUITE_FUEL: u64 = 50_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SuiteError {
    /// The client's suite is malformed or trapped. Not the solver's fault.
    BadSuite,
    /// The solution does not load or lacks the required exports.
    BadSolution,
    SolutionTooLarge,
    BadCaseCount,
    /// The solution trapped, ran out of fuel or returned an invalid range.
    Crashed { case: u32 },
    /// The suite rejected the output.
    Rejected { case: u32 },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SuiteReport {
    /// Fuel the solution used in its most expensive case.
    pub max_fuel: u64,
}

struct Sandbox {
    store: Store<StoreLimits>,
    instance: Instance,
    memory: Memory,
    buffer: usize,
}

impl Sandbox {
    fn load(wasm: &[u8], fuel: u64) -> Option<Self> {
        let mut config = Config::default();
        config.consume_fuel(true);
        let engine = Engine::new(&config);
        let module = Module::new(&engine, wasm).ok()?;
        let limits = StoreLimitsBuilder::new().memory_size(MAX_MEMORY).build();
        let mut store = Store::new(&engine, limits);
        store.limiter(|limits| limits);
        store.set_fuel(fuel).ok()?;
        let instance = Linker::new(&engine)
            .instantiate_and_start(&mut store, &module)
            .ok()?;
        let memory = instance.get_memory(&store, "memory")?;
        let address: TypedFunc<(), i32> = instance.get_typed_func(&store, "buffer").ok()?;
        let buffer = address.call(&mut store, ()).ok()? as u32 as usize;
        Some(Self { store, instance, memory, buffer })
    }

    fn func<P: WasmParams, R: WasmResults>(&self, name: &str) -> Option<TypedFunc<P, R>> {
        self.instance.get_typed_func(&self.store, name).ok()
    }

    fn write(&mut self, parts: &[&[u8]]) -> Option<()> {
        let mut at = self.buffer;
        for part in parts {
            self.memory.write(&mut self.store, at, part).ok()?;
            at += part.len();
        }
        Some(())
    }

    fn read(&self, packed: i64) -> Option<Vec<u8>> {
        let (address, len) = ((packed as u64 >> 32) as usize, packed as u32 as usize);
        if len > MAX_VALUE {
            return None;
        }
        let mut out = vec![0; len];
        self.memory.read(&self.store, address, &mut out).ok()?;
        Some(out)
    }

    /// Calls with a fresh fuel budget and returns the result with the fuel used.
    fn call<P: WasmParams, R: WasmResults>(
        &mut self,
        func: &TypedFunc<P, R>,
        params: P,
        fuel: u64,
    ) -> Option<(R, u64)> {
        self.store.set_fuel(fuel).ok()?;
        let result = func.call(&mut self.store, params).ok()?;
        Some((result, fuel - self.store.get_fuel().ok()?))
    }
}

pub fn run_suite(
    suite: &[u8],
    solution: &[u8],
    seed: &Hash,
    cases: u32,
    fuel_per_case: u64,
) -> Result<SuiteReport, SuiteError> {
    use SuiteError::*;
    if cases == 0 || cases > MAX_CASES {
        return Err(BadCaseCount);
    }
    let mut suite = Sandbox::load(suite, SUITE_FUEL).ok_or(BadSuite)?;
    let generate = suite.func::<i32, i64>("generate").ok_or(BadSuite)?;
    let check = suite.func::<(i32, i32), i32>("check").ok_or(BadSuite)?;
    let mut solution = Sandbox::load(solution, fuel_per_case).ok_or(BadSolution)?;
    let solve = solution.func::<i32, i64>("solve").ok_or(BadSolution)?;

    let mut max_fuel = 0;
    for case in 0..cases {
        suite.write(&[seed]).ok_or(BadSuite)?;
        let (packed, _) = suite.call(&generate, case as i32, SUITE_FUEL).ok_or(BadSuite)?;
        let input = suite.read(packed).ok_or(BadSuite)?;

        let crashed = Crashed { case };
        solution.write(&[&input]).ok_or(crashed)?;
        let (packed, fuel) = solution
            .call(&solve, input.len() as i32, fuel_per_case)
            .ok_or(crashed)?;
        let output = solution.read(packed).ok_or(crashed)?;
        max_fuel = max_fuel.max(fuel);

        // An output that does not fit the suite's memory is the solver's fault.
        suite.write(&[&input, &output]).ok_or(Rejected { case })?;
        let lens = (input.len() as i32, output.len() as i32);
        let (verdict, _) = suite.call(&check, lens, SUITE_FUEL).ok_or(Rejected { case })?;
        if verdict != 1 {
            return Err(Rejected { case });
        }
    }
    Ok(SuiteReport { max_fuel })
}
