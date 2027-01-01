//! Sort u32 LE numbers ascending. Pair it with a fuel limit to rule out
//! quadratic solutions.
#![no_std]
use greenlight_abi::{io, ret, u32_at, Rng};

const MAX_ITEMS: u64 = 256;

#[no_mangle]
pub extern "C" fn generate(case: i32) -> i64 {
    let (seed, out) = io(32);
    let mut rng = Rng::new(seed, case);
    // Case 0 is empty, case 1 is full length, the rest vary.
    let items = match case {
        0 => 0,
        1 => MAX_ITEMS,
        _ => rng.range(1, MAX_ITEMS),
    } as usize;
    // A small range on odd cases forces duplicates.
    let max = if case % 2 == 1 { 16 } else { u32::MAX as u64 };
    for i in 0..items {
        out[i * 4..i * 4 + 4].copy_from_slice(&(rng.range(0, max) as u32).to_le_bytes());
    }
    ret(out, items * 4)
}

#[no_mangle]
pub extern "C" fn check(input_len: i32, output_len: i32) -> i32 {
    if input_len != output_len {
        return 0;
    }
    let len = input_len as usize;
    let (args, _) = io(len * 2);
    let mut expected = [0u32; MAX_ITEMS as usize];
    let expected = &mut expected[..len / 4];
    for (i, slot) in expected.iter_mut().enumerate() {
        *slot = u32_at(args, i);
    }
    expected.sort_unstable();
    expected.iter().enumerate().all(|(i, n)| *n == u32_at(&args[len..], i)) as i32
}
