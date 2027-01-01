/** A plan in plain English, for the form, the bounty page and solvers. */
import { divides, printFormula } from "./formula";
import type { Expr, Field, Op, Plan, Round, Value } from "./types";

const number = (value: bigint | number) => value.toLocaleString("en-US");

export function formatValue(value: Value): string {
  if (!Array.isArray(value)) return number(value);
  return value.length ? `[${value.map(number).join(", ")}]` : "empty list";
}

const range = (min: bigint | number, max: bigint | number) =>
  min === max ? number(min) : `${number(min)} to ${number(max)}`;

export function describeField({ min, max, items }: Field): string {
  const values = min === max ? `equal to ${number(min)}` : `from ${range(min, max)}`;
  if (!items) return `a whole number ${values}`;
  const noun = items.max === 1 ? "number" : "numbers";
  return `a list of ${range(items.min, items.max)} whole ${noun}, each ${values}`;
}

const COMPARE: Record<Op, string> = {
  "<": "less than ",
  "<=": "at most ",
  ">": "more than ",
  ">=": "at least ",
  "=": "",
  "!=": "not ",
};
const ROUNDED: Record<Round, string> = {
  down: "rounded down",
  up: "rounded up",
  nearest: "rounded to the nearest whole number, with halves going up",
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function describeRules(plan: Plan): string[] {
  const names = plan.fields.map((field) => field.name);
  const say = (e: Expr) => (e.kind === "const" ? number(e.value) : printFormula(e, names));
  const { answer } = plan;

  if (answer.kind === "split") {
    const [total, weights] = [names[answer.total], names[answer.weights]];
    return [
      `Give one share for each item in ${weights}.`,
      `The shares add up to exactly ${total}.`,
      `Each share is less than 1 away from its exact part of ${total}.`,
    ];
  }

  if (answer.kind === "list") {
    const { change, first } = answer;
    const lines = [`Start with ${names[answer.from]}.`];
    for (const { op, than } of answer.keep)
      lines.push(`Keep only items that are ${COMPARE[op]}${say(than)}.`);
    if (change) {
      const round = divides(change.to) ? `, ${ROUNDED[change.round]}` : "";
      lines.push(`Change each item to ${say(change.to)}${round}.`);
    }
    if (answer.unique) lines.push("Remove repeats and keep the first of each.");
    if (answer.order !== "given")
      lines.push(`Sort from ${answer.order === "up" ? "low to high" : "high to low"}.`);
    if (first) lines.push(`Keep the first ${say(first)}${divides(first) ? ", rounded down" : ""}.`);
    return lines;
  }

  const name = plan.answerName;
  const lines = answer.rules.map(({ when, then }) => {
    const all = when.map((c) => `${say(c.left)} is ${COMPARE[c.op]}${say(c.right)}`).join(" and ");
    const start = all ? `When ${all}` : "In every case";
    return `${start}, ${name} is ${say(then)}.`;
  });
  const last = `${name} is ${say(answer.otherwise)}.`;
  lines.push(lines.length ? `Otherwise, ${last}` : capital(last));
  if ([...answer.rules.map((rule) => rule.then), answer.otherwise].some(divides))
    lines.push(`If ${name} is not a whole number, it is ${ROUNDED[answer.round]}.`);
  return lines;
}

export function describeCase(plan: Plan, index: number): string {
  const narrowed = plan.cases[index];
  if (!narrowed?.length) return "Everything is random";
  return plan.fields
    .map((field, i) => {
      const spec = narrowed.find((n) => n.field === i)?.spec;
      if (!spec) return `${field.name} is random`;
      const { min, max, items } = spec;
      if (!items)
        return `${field.name} is ${min === max ? number(min) : `from ${range(min, max)}`}`;
      if (items.max === 0) return `${field.name} is empty`;
      const one = items.min === 1 && items.max === 1;
      const size = `${field.name} has ${range(items.min, items.max)} ${one ? "item" : "items"}`;
      if (min === field.min && max === field.max) return size;
      if (min !== max) return `${size}, ${one ? "" : "each "}from ${range(min, max)}`;
      return `${size}, ${one ? "equal to" : "each"} ${number(min)}`;
    })
    .join("; ");
}

const KEYWORDS = new Set(
  (
    "abstract as async await become box break const continue crate do dyn else enum extern false " +
    "final fn for gen if impl in let loop macro match mod move mut override priv pub ref return " +
    "self static struct super trait true try type typeof unsafe unsized use virtual where while yield"
  ).split(" "),
);

function parameterNames(fields: Field[]): string[] {
  const used = new Set<string>();
  return fields.map((field, index) => {
    let base = field.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (!/^[a-z]/.test(base)) base = base ? `input_${base}` : `input_${index + 1}`;
    if (KEYWORDS.has(base)) base += "_value";
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
    used.add(name);
    return name;
  });
}

// Client text must stay inside the comment: no line breaks, control or direction characters.
const comment = (text: string) =>
  text
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .map((line) => `// ${line.replace(/\p{C}/gu, " ")}`.trimEnd());

export function starterCode(plan: Plan): string {
  const list = plan.answer.kind !== "number";
  const params = parameterNames(plan.fields)
    .map((name, i) => `${name}: ${plan.fields[i].items ? "&[i64]" : "i64"}`)
    .join(", ");
  const read = plan.fields.map((field, i) =>
    field.items
      ? `    let n${i} = next();\n    let a${i}: Vec<i64> = (0..n${i}).map(|_| next()).collect();`
      : `    let a${i} = next();`,
  );
  const args = plan.fields.map((field, i) => (field.items ? `&a${i}` : `a${i}`)).join(", ");
  const write = list
    ? `    let result = answer(${args});
    let count = result.len() as i64;
    let out: Vec<u8> = std::iter::once(count).chain(result).flat_map(i64::to_le_bytes).collect();`
    : `    let out = answer(${args}).to_le_bytes().to_vec();`;

  return `${[
    "What your code must do:",
    ...describeRules(plan),
    "",
    "In the client's own words (not tested):",
    plan.about,
    "",
    "Build:",
    "rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=s -C strip=symbols -C panic=abort solution.rs",
  ]
    .flatMap(comment)
    .join("\n")}

#![allow(unused_variables)]

// TODO: write your code here and return the answer.
fn answer(${params}) -> ${list ? "Vec<i64>" : "i64"} {
    ${list ? "Vec::new()" : "0"}
}

// Everything below reads the inputs and writes your answer. You should not need to change it.
const SIZE: usize = 16 * 1024;
static mut BUFFER: [u8; SIZE] = [0; SIZE];

fn pack(address: *const u8, len: usize) -> i64 {
    ((address as u64) << 32 | len as u64) as i64
}

#[no_mangle]
pub extern "C" fn buffer() -> i64 {
    pack(std::ptr::addr_of!(BUFFER).cast(), SIZE)
}

#[no_mangle]
pub extern "C" fn solve(len: i32) -> i64 {
    // SAFETY: the host writes \`len\` bytes before the call, and nothing else runs meanwhile.
    let input: &[u8] =
        unsafe { std::slice::from_raw_parts(std::ptr::addr_of!(BUFFER).cast(), len as usize) };
    let mut words = input.chunks_exact(8).map(|w| i64::from_le_bytes(w.try_into().unwrap()));
    let mut next = || words.next().unwrap_or(0);
${read.join("\n")}
${write}
    let len = out.len();
    pack(out.leak().as_ptr(), len)
}

// This small allocator keeps the module under the size limit. It never gives memory back.
struct Bump;
static mut NEXT: usize = 0;

unsafe impl std::alloc::GlobalAlloc for Bump {
    unsafe fn alloc(&self, layout: std::alloc::Layout) -> *mut u8 {
        use std::arch::wasm32::{memory_grow, memory_size};
        if NEXT == 0 {
            NEXT = memory_size(0) * 65536;
        }
        let at = (NEXT + layout.align() - 1) & !(layout.align() - 1);
        let end = at + layout.size();
        let have = memory_size(0) * 65536;
        if end > have && memory_grow(0, (end - have + 65535) / 65536) == usize::MAX {
            return std::ptr::null_mut();
        }
        NEXT = end;
        at as *mut u8
    }

    unsafe fn dealloc(&self, _: *mut u8, _: std::alloc::Layout) {}
}

#[global_allocator]
static ALLOCATOR: Bump = Bump;
`;
}
