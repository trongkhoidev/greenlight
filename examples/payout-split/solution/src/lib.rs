//! Cumulative rounding: each share is the difference of two rounded prefix sums,
//! so the shares always add up to the total.
#![no_std]
use greenlight_abi::{io, ret, u32_at, u64_at};

#[no_mangle]
pub extern "C" fn solve(len: i32) -> i64 {
    let (input, out) = io(len as usize);
    let (total, weights) = (u64_at(input, 0) as u128, &input[8..]);
    let payees = weights.len() / 4;
    let weight_sum: u128 = (0..payees).map(|i| u32_at(weights, i) as u128).sum();
    let (mut prefix, mut paid) = (0u128, 0u128);
    for i in 0..payees {
        prefix += u32_at(weights, i) as u128;
        let due = total * prefix / weight_sum;
        out[i * 8..i * 8 + 8].copy_from_slice(&((due - paid) as u64).to_le_bytes());
        paid = due;
    }
    ret(out, payees * 8)
}
