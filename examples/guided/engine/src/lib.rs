//! Draws inputs, works out answers and checks them by following a guided plan.
//! The byte format is in docs/guided-suites.md. A malformed plan traps.
#![no_std]
use greenlight_abi::Rng;

const FIELDS: usize = 6;
const ITEMS: usize = 100;
const DEPTH: usize = 16;

/// An empty slot: the magic the browser searches for, then zeros.
pub const fn slot<const N: usize>(magic: &[u8; 8]) -> [u8; N] {
    let mut slot = [0; N];
    let mut i = 0;
    while i < magic.len() {
        slot[i] = magic[i];
        i += 1;
    }
    slot
}

/// The plan the browser wrote after the magic and the length.
pub fn plan(slot: &[u8; 4096]) -> &[u8] {
    &slot[10..10 + usize::from(u16::from_le_bytes([slot[8], slot[9]]))]
}

/// The little-endian numbers of one field, as they sit in the input.
type Words<'a> = &'a [[u8; 8]];
/// An exact value. The second part is always positive.
type Fraction = (i64, i64);

#[derive(Clone, Copy, Default)]
struct Spec {
    list: bool,
    min: i64,
    max: i64,
    items: (u64, u64),
}

#[derive(Clone, Copy)]
struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn byte(&mut self) -> u8 {
        let (&first, rest) = self.0.split_first().unwrap();
        self.0 = rest;
        first
    }

    fn uint(&mut self) -> u64 {
        let (mut value, mut shift) = (0, 0);
        loop {
            let byte = self.byte();
            value |= u64::from(byte & 127) << shift;
            if byte < 128 {
                return value;
            }
            shift += 7;
        }
    }

    fn int(&mut self) -> i64 {
        let zigzag = self.uint();
        (zigzag >> 1) as i64 ^ -((zigzag & 1) as i64)
    }

    fn spec(&mut self, list: bool) -> Spec {
        let (min, max) = (self.int(), self.int());
        let items = if list { (self.uint(), self.uint()) } else { (0, 0) };
        Spec { list, min, max, items }
    }

    /// Passes over a formula without working it out, so it cannot trap.
    fn skip(&mut self) {
        loop {
            match self.byte() {
                0 => return,
                // A field number is small enough to read as a count.
                1..=6 => {
                    self.uint();
                }
                _ => {}
            }
        }
    }

    /// The conditions and the change of a list answer.
    fn skip_filter(&mut self) {
        conditions(self, &[], 0, true, false);
        if self.byte() != 0 {
            self.skip();
            self.byte();
        }
    }

    fn fields(&mut self, specs: &mut [Spec; FIELDS]) -> usize {
        let count = self.uint() as usize;
        for spec in &mut specs[..count] {
            let list = self.byte() != 0;
            *spec = self.spec(list);
        }
        count
    }

    fn skip_answer(&mut self) {
        match self.byte() {
            0 => {
                self.byte();
                for _ in 0..self.uint() {
                    conditions(self, &[], 0, false, false);
                    self.skip();
                }
                self.skip();
            }
            1 => {
                self.byte();
                self.skip_filter();
                self.byte();
                self.byte();
                if self.byte() != 0 {
                    self.skip();
                }
            }
            _ => {
                self.byte();
                self.byte();
            }
        }
    }
}

/// Whether all conditions hold. Reads past all of them either way, and works
/// none out after the first that fails. A list condition has the item on the left.
fn conditions(r: &mut Reader, fields: &[Words], item: i64, list: bool, live: bool) -> bool {
    let mut all = live;
    for _ in 0..r.uint() {
        let op = r.byte();
        if all {
            let left = if list { (item, 1) } else { eval(r, fields, item) };
            all = holds(op, left, eval(r, fields, item));
        } else {
            if !list {
                r.skip();
            }
            r.skip();
        }
    }
    all
}

fn int(word: [u8; 8]) -> i64 {
    i64::from_le_bytes(word)
}

fn eval(r: &mut Reader, fields: &[Words], item: i64) -> Fraction {
    let mut stack = [(0, 0); DEPTH];
    let mut top = 0;
    loop {
        let op = r.byte();
        let value = match op {
            0 => return stack[0],
            1 => (r.int(), 1),
            2..=6 => {
                let words = fields[r.byte() as usize];
                // A number field is a list of one, so reducing it gives the number.
                let value = if op == 4 {
                    words.len() as i64
                } else {
                    let numbers = words.iter().map(|&word| int(word));
                    let value = numbers.reduce(|a, b| match op {
                        3 => a + b,
                        5 => a.min(b),
                        _ => a.max(b),
                    });
                    // Only a sum has an answer for an empty list.
                    assert!(op == 3 || value.is_some());
                    value.unwrap_or(0)
                };
                (value, 1)
            }
            7 => (item, 1),
            16 | 17 => {
                top -= 1;
                (round(stack[top], op - 16), 1)
            }
            _ => {
                top -= 2;
                let ((a, b), (mut c, mut d)) = (stack[top], stack[top + 1]);
                // Dividing is multiplying by the reciprocal, taking away is adding the negative.
                if op == 13 {
                    assert!(c != 0);
                    (c, d) = (d * c.signum(), c.abs());
                }
                if op == 11 {
                    c = -c;
                }
                match op {
                    10 | 11 => (a * d + c * b, b * d),
                    12 | 13 => (a * c, b * d),
                    // 14 is the smaller of two, 15 the larger.
                    _ if (a * d < c * b) == (op == 14) => (a, b),
                    _ => (c, d),
                }
            }
        };
        stack[top] = value;
        top += 1;
    }
}

/// 0 rounds down, 1 up, 2 to the nearest with halves up.
fn round((num, den): Fraction, mode: u8) -> i64 {
    // All three are one rounding down, and division is long code.
    let (num, den) = match mode {
        0 => (num, den),
        1 => (num + den - 1, den),
        _ => (2 * num + den, 2 * den),
    };
    num / den - i64::from(num % den < 0)
}

fn holds(op: u8, (a, b): Fraction, (c, d): Fraction) -> bool {
    let (left, right) = (a * d, c * b);
    // 0 is less, 1 equal, 2 greater. Each operator has three bits, one for each.
    let sign = u8::from(left >= right) + u8::from(left > right);
    0b101_010_110_100_011_001_u32 >> (3 * op + sign) & 1 != 0
}

/// Writes inputs for one case and returns their length.
pub fn generate(plan: &[u8], seed: &[u8], case: i32, out: &mut [u8]) -> usize {
    let mut r = Reader(plan);
    let mut specs = [Spec::default(); FIELDS];
    let fields = r.fields(&mut specs);
    r.skip_answer();
    // A case the plan lists narrows some fields. The others stay as they were.
    for number in 0..r.uint() {
        for _ in 0..r.uint() {
            let field = r.byte() as usize;
            let spec = &mut specs[field];
            let narrow = r.spec(spec.list);
            if number == case as u64 {
                *spec = narrow;
            }
        }
    }

    let mut rng = Rng::new(seed, case);
    let out = out.as_chunks_mut::<8>().0;
    let mut at = 0;
    for spec in &specs[..fields] {
        let mut count = 1;
        if spec.list {
            count = rng.range(spec.items.0, spec.items.1);
            out[at] = count.to_le_bytes();
            at += 1;
        }
        for _ in 0..count {
            let value = spec.min + rng.range(0, (spec.max - spec.min) as u64) as i64;
            out[at] = value.to_le_bytes();
            at += 1;
        }
    }
    at * 8
}

/// Finds the numbers of every field and returns the reader at the answer.
fn open<'a>(plan: &'a [u8], input: &'a [u8], fields: &mut [Words<'a>; FIELDS]) -> Reader<'a> {
    let mut r = Reader(plan);
    let mut words = input.as_chunks::<8>().0;
    let mut specs = [Spec::default(); FIELDS];
    let count = r.fields(&mut specs);
    for (field, spec) in fields.iter_mut().zip(&specs[..count]) {
        let mut len = 1;
        if spec.list {
            let (first, rest) = words.split_first().unwrap();
            len = int(*first) as usize;
            words = rest;
        }
        (*field, words) = words.split_at(len);
    }
    r
}

/// Writes the right answer for an input and returns its length.
pub fn solve(plan: &[u8], input: &[u8], out: &mut [u8]) -> usize {
    let mut fields: [Words; FIELDS] = [&[]; FIELDS];
    let r = open(plan, input, &mut fields);
    answer(r, &fields, out)
}

/// `solve`, once the fields are found.
fn answer(mut r: Reader, fields: &[Words; FIELDS], out: &mut [u8]) -> usize {
    let out = out.as_chunks_mut::<8>().0;
    let len = match r.byte() {
        0 => {
            out[0] = number(r, fields).to_le_bytes();
            1
        }
        1 => list(r, fields, out),
        _ => split(r, fields, out),
    };
    len * 8
}

fn number(mut r: Reader, fields: &[Words]) -> i64 {
    let mode = r.byte();
    for _ in 0..r.uint() {
        if conditions(&mut r, fields, 0, false, true) {
            break;
        }
        r.skip();
    }
    // The formula of the first rule that holds, or the one after the last rule.
    round(eval(&mut r, fields, 0), mode)
}

fn list(mut r: Reader, fields: &[Words], out: &mut [[u8; 8]]) -> usize {
    let from = fields[r.byte() as usize];
    let filter = r;
    r.skip_filter();
    let (unique, order) = (r.byte() != 0, r.byte());

    let kept = &mut out[1..];
    let mut len = 0;
    for &word in from {
        let item = int(word);
        let mut f = filter;
        if !conditions(&mut f, fields, item, true, true) {
            continue;
        }
        let mut value = item;
        if f.byte() != 0 {
            let exact = eval(&mut f, fields, item);
            value = round(exact, f.byte());
        }
        let (done, free) = kept.split_at_mut(len);
        if unique && done.contains(&value.to_le_bytes()) {
            continue;
        }
        // Insertion sort in one forward pass: far smaller than the sort in core.
        if order != 0 {
            for slot in done {
                let other = int(*slot);
                if order == 1 && value < other || order == 2 && value > other {
                    *slot = value.to_le_bytes();
                    value = other;
                }
            }
        }
        free[0] = value.to_le_bytes();
        len += 1;
    }
    if r.byte() != 0 {
        let first = round(eval(&mut r, fields, 0), 0);
        len = first.clamp(0, len as i64) as usize;
    }

    out[0] = (len as u64).to_le_bytes();
    len + 1
}

/// The total, the weights and the sum of the weights.
fn shares<'a>(mut r: Reader, fields: &[Words<'a>]) -> (i64, Words<'a>, i64) {
    let total = int(fields[r.byte() as usize][0]);
    let weights = fields[r.byte() as usize];
    (total, weights, weights.iter().map(|&word| int(word)).sum())
}

/// Cumulative rounding, so the shares always add up to the total.
fn split(r: Reader, fields: &[Words], out: &mut [[u8; 8]]) -> usize {
    let (total, weights, sum) = shares(r, fields);
    out[0] = (weights.len() as u64).to_le_bytes();
    let (mut prefix, mut paid) = (0, 0);
    for (share, &weight) in out[1..].iter_mut().zip(weights) {
        prefix += int(weight);
        let due = round((total * prefix, sum), 0);
        *share = (due - paid).to_le_bytes();
        paid = due;
    }
    weights.len() + 1
}

/// Whether an output is acceptable. The output comes from the solver and is not trusted.
pub fn check(plan: &[u8], input: &[u8], output: &[u8]) -> bool {
    let mut fields: [Words; FIELDS] = [&[]; FIELDS];
    let mut r = open(plan, input, &mut fields);
    let start = r;
    // A number or a list has one right answer.
    if r.byte() != 2 {
        let mut right = [0; 8 * (ITEMS + 1)];
        let len = answer(start, &fields, &mut right);
        return output == &right[..len];
    }

    // A split may round either way, as long as the shares add up.
    let (total, weights, sum) = shares(r, &fields);
    let words = output.as_chunks::<8>().0;
    if output.len() != 8 * (weights.len() + 1) || int(words[0]) != weights.len() as i64 {
        return false;
    }
    let mut paid = 0;
    for (&share, &weight) in words[1..].iter().zip(weights) {
        let share = int(share);
        // The range test comes first so that the product cannot overflow.
        if share < 0 || share > total || (share * sum).abs_diff(total * int(weight)) >= sum as u64 {
            return false;
        }
        paid += share;
    }
    paid == total
}
