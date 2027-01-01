#![no_std]
use greenlight_abi::{io, ret, u32_at};

#[no_mangle]
pub extern "C" fn solve(len: i32) -> i64 {
    let len = len as usize;
    let (input, out) = io(len);
    let mut numbers = [0u32; 1024];
    let numbers = &mut numbers[..len / 4];
    for (i, slot) in numbers.iter_mut().enumerate() {
        *slot = u32_at(input, i);
    }
    numbers.sort_unstable();
    for (bytes, number) in out.chunks_exact_mut(4).zip(numbers.iter()) {
        bytes.copy_from_slice(&number.to_le_bytes());
    }
    ret(out, len)
}
