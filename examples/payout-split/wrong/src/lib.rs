//! The bug this bounty exists for: rounding every share down loses the dust.
#![no_std]
use greenlight_abi::{io, ret, u32_at, u64_at};

#[no_mangle]
pub extern "C" fn solve(len: i32) -> i64 {
    let (input, out) = io(len as usize);
    let (total, weights) = (u64_at(input, 0) as u128, &input[8..]);
    let payees = weights.len() / 4;
    let weight_sum: u128 = (0..payees).map(|i| u32_at(weights, i) as u128).sum();
    for i in 0..payees {
        let share = (total * u32_at(weights, i) as u128 / weight_sum) as u64;
        out[i * 8..i * 8 + 8].copy_from_slice(&share.to_le_bytes());
    }
    ret(out, payees * 8)
}
