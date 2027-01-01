//! Solves the "Delivery fee" example of the guided form.
//!
//! Input: order total, then weight, each an i64 LE. Output: the fee as an i64 LE.
#![no_std]
use greenlight_abi::{io, ret, u64_at};

#[no_mangle]
pub extern "C" fn solve(len: i32) -> i64 {
    let (input, out) = io(len as usize);
    let (order_total, weight) = (u64_at(input, 0) as i64, u64_at(input, 1) as i64);
    let fee = if order_total >= 5000 { 0 } else { 500 + weight * 20 };
    out[..8].copy_from_slice(&fee.to_le_bytes());
    ret(out, 8)
}
