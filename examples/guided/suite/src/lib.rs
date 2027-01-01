//! The acceptance suite of every guided bounty. The browser writes the client's
//! plan into the slot and changes nothing else.
#![no_std]
use core::{hint::black_box, ptr::addr_of};
use greenlight_abi::{io, ret};
use guided_engine::slot;

static mut SLOT: [u8; 4096] = slot(b"GLPLAN01");

fn plan() -> &'static [u8] {
    // SAFETY: nothing writes the slot. The black box stops the compiler assuming it stays empty.
    guided_engine::plan(unsafe { &*black_box(addr_of!(SLOT)) })
}

#[no_mangle]
pub extern "C" fn generate(case: i32) -> i64 {
    let (seed, out) = io(32);
    let len = guided_engine::generate(plan(), seed, case, out);
    ret(out, len)
}

#[no_mangle]
pub extern "C" fn check(input_len: i32, output_len: i32) -> i32 {
    let (input_len, output_len) = (input_len as usize, output_len as usize);
    let (args, _) = io(input_len + output_len);
    let (input, output) = args.split_at(input_len);
    guided_engine::check(plan(), input, output) as i32
}
