//! The few lines every suite and solution needs. Writing a module without this
//! crate is fine: only the exports described in the README matter.
#![no_std]

use core::ptr::addr_of_mut;

pub const CAPACITY: usize = 16 * 1024;

#[repr(align(8))]
#[allow(dead_code)]
struct Aligned([u8; CAPACITY]);

static mut BUFFER: Aligned = Aligned([0; CAPACITY]);
static mut OUTPUT: Aligned = Aligned([0; CAPACITY]);

/// Where the host writes arguments, and how much fits there.
#[no_mangle]
pub extern "C" fn buffer() -> i64 {
    pack(addr_of_mut!(BUFFER) as usize, CAPACITY)
}

fn pack(address: usize, len: usize) -> i64 {
    ((address as u64) << 32 | len as u64) as i64
}

/// The argument bytes and a separate output area.
pub fn io(len: usize) -> (&'static [u8], &'static mut [u8]) {
    // SAFETY: WebAssembly here is single threaded, the two statics do not
    // overlap, and each export takes the pair exactly once per call.
    unsafe {
        let input = &*(addr_of_mut!(BUFFER) as *const [u8; CAPACITY]);
        let output = &mut *(addr_of_mut!(OUTPUT) as *mut [u8; CAPACITY]);
        (&input[..len], output)
    }
}

/// Packs the first `len` bytes of `output` as a return value.
pub fn ret(output: &[u8], len: usize) -> i64 {
    pack(output.as_ptr() as usize, len)
}

pub fn u32_at(bytes: &[u8], index: usize) -> u32 {
    u32::from_le_bytes(bytes[index * 4..index * 4 + 4].try_into().unwrap())
}

pub fn u64_at(bytes: &[u8], index: usize) -> u64 {
    u64::from_le_bytes(bytes[index * 8..index * 8 + 8].try_into().unwrap())
}

/// SplitMix64, seeded from the contract's seed and the case number.
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: &[u8], case: i32) -> Self {
        let mixed = (0..4).fold(0u64, |acc, i| acc.rotate_left(17) ^ u64_at(seed, i));
        Self(mixed ^ (case as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
    }

    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform enough for tests: `low..=high`.
    pub fn range(&mut self, low: u64, high: u64) -> u64 {
        low + self.next() % (high - low + 1)
    }
}

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
