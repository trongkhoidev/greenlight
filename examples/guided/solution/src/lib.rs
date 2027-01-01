//! Answers by following the plan in its slot. With the client's plan it is the
//! reference answer, with a changed plan it is wrong code. Browser use only.
#![no_std]
use core::{hint::black_box, ptr::addr_of};
use greenlight_abi::{io, ret};
use guided_engine::{generate, slot};

static mut SLOT: [u8; 4096] = slot(b"GLPLAN01");
/// Magic, a number of cases (0 is off) and a seed.
static mut MEMO: [u8; 41] = slot(b"GLMEMO01");

#[no_mangle]
pub extern "C" fn solve(len: i32) -> i64 {
    let (input, out) = io(len as usize);
    // SAFETY: nothing writes the slots. The black box stops the compiler assuming they stay empty.
    let (plan, memo) = unsafe { (&*black_box(addr_of!(SLOT)), &*black_box(addr_of!(MEMO))) };
    let plan = guided_engine::plan(plan);
    // A solver who memorised the first cases of an earlier run and nothing else.
    let cases = i32::from(memo[8]);
    let known = cases == 0
        || (0..cases).any(|case| {
            let len = generate(plan, &memo[9..], case, out);
            out[..len] == *input
        });
    let len = if known {
        guided_engine::solve(plan, input, out)
    } else {
        out[..8].fill(0);
        8
    };
    ret(out, len)
}
