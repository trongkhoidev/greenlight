//! Split a payout by weight without losing or inventing a single stroop.
//!
//! Input: total (u64 LE), then one u32 LE weight per payee.
//! Output: one u64 LE share per payee. Shares must add up to the total, and each
//! must be within one stroop of its exact proportional value.
#![no_std]
use greenlight_abi::{io, ret, u32_at, u64_at, Rng};

#[no_mangle]
pub extern "C" fn generate(case: i32) -> i64 {
    let (seed, out) = io(32);
    let mut rng = Rng::new(seed, case);
    // The first cases are fixed edge cases, the rest are random.
    let (total, payees, max_weight) = match case {
        0 => (0, 3, 10),
        1 => (1, 7, 1),
        2 => (100_0000001, 3, 1),
        3 => (u64::MAX, 5, u32::MAX as u64),
        _ => (rng.range(0, 1 << 50), rng.range(1, 24) as usize, rng.range(1, 10_000)),
    };
    out[..8].copy_from_slice(&total.to_le_bytes());
    for i in 0..payees {
        // The first weight is never zero, so the sum of weights is positive.
        let weight = rng.range((i == 0) as u64, max_weight) as u32;
        out[8 + i * 4..12 + i * 4].copy_from_slice(&weight.to_le_bytes());
    }
    ret(out, 8 + payees * 4)
}

#[no_mangle]
pub extern "C" fn check(input_len: i32, output_len: i32) -> i32 {
    let (input_len, output_len) = (input_len as usize, output_len as usize);
    let (args, _) = io(input_len + output_len);
    let (input, shares) = args.split_at(input_len);
    let (total, weights) = (u64_at(input, 0) as u128, &input[8..]);
    let payees = weights.len() / 4;
    if shares.len() != payees * 8 {
        return 0;
    }
    let weight_sum: u128 = (0..payees).map(|i| u32_at(weights, i) as u128).sum();
    let mut paid = 0u128;
    for i in 0..payees {
        let share = u64_at(shares, i) as u128;
        let exact = total * u32_at(weights, i) as u128;
        if (share * weight_sum).abs_diff(exact) >= weight_sum {
            return 0;
        }
        paid += share;
    }
    (paid == total) as i32
}
