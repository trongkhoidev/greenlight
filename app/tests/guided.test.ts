import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSuite } from "../agent/core";
import {
  SLOT,
  decodePlan,
  decodeValues,
  encodePlan,
  encodeValues,
  readPlan,
  writeMemory,
  writePlan,
} from "../lib/guided/codec";
import { answerFor, previewCases } from "../lib/guided/engine";
import { parseFormula, printFormula } from "../lib/guided/formula";
import type { Expr, Plan, Value } from "../lib/guided/types";
import {
  describeCase,
  describeField,
  describeRules,
  formatValue,
  starterCode,
} from "../lib/guided/words";

const FIELDS = [
  { name: "order total", kind: "number" },
  { name: "order", kind: "number" },
  { name: "prices", kind: "list" },
  { name: "weight", kind: "number" },
] as const;
const fields = [...FIELDS];
const names = fields.map((field) => field.name);

// A small seeded generator, so that a failure can be repeated.
let state = 12345;
const random = (limit: number) => {
  state = (state * 48271) % 2147483647;
  return state % limit;
};

test("formulas parse as typed", () => {
  for (const [text, printed] of [
    ["500 + weight * 2", "500 + weight * 2"],
    ["  Order   Total − order × 2 ÷ 4 ", "order total - order * 2 / 4"],
    ["(weight + 1) * 2", "(weight + 1) * 2"],
    ["weight - (1 - 2)", "weight - (1 - 2)"],
    ["1.5", "3 / 2"],
    ["-1.5", "-3 / 2"],
    ["2.000000", "2"],
    ["10 / 100", "10 / 100"],
    ["-weight", "0 - weight"],
    ["-5 - -(3)", "-5 - -3"],
    ["min(1, 2, weight)", "min(1, 2, weight)"],
    ["MAX(0, RoundDown(weight / 3))", "max(0, rounddown(weight / 3))"],
    ["roundup(sum(prices) / count(prices))", "roundup(sum(prices) / count(prices))"],
    ["smallest( PRICES ) + largest(prices)", "smallest(prices) + largest(prices)"],
  ])
    assert.equal(printFormula(parseFormula(text, fields), names), printed, text);
  assert.equal(printFormula(parseFormula("item * 2", fields, true), names), "item * 2");
});

test("bad formulas say what is wrong", () => {
  for (const [text, message] of [
    ["", /^Enter a formula$/],
    ["   ", /^Enter a formula$/],
    ["5,000 + 1", /without commas/],
    ["max(weight, 1,000)", /without commas/],
    ["1,5", /without commas/],
    ["wieght * 2", /Unknown word "wieght".*order total, order, prices, weight/],
    ["orders", /Unknown word "orders"/],
    ["prices + 1", /sum\(prices\) or count\(prices\)/],
    ["sum(weight)", /name of a list/],
    ["sum", /Put brackets/],
    ["min(1)", /at least two/],
    ["roundup(1, 2)", /only one/],
    ["item + 1", /"item" can only/],
    ["(1 + 2", /closing bracket/],
    ["1 +", /stops too early/],
    ["1 2", /not expected/],
    ["2weight", /not expected/],
    ["1.", /"\." cannot be used/],
    ["1 $ 2", /"\$" cannot be used/],
    ["1.1234567", /6 digits/],
    ["9223372036854775808", /too large/],
    [`1${" + 1".repeat(75)}`, /too long/],
    [`1${"+1".repeat(40)}`, /too complex/],
    [`${"1+(".repeat(16)}1${")".repeat(16)}`, /too complex/],
  ] as const)
    assert.throws(() => parseFormula(text, fields), { message }, text);
  // 131 typed characters, but more than 300 once printed with "/ 100".
  const long = [{ name: "w".repeat(120), kind: "number" as const }];
  assert.throws(() => parseFormula(`${long[0].name}${"%".repeat(31)}`, long), /too long/);
});

function expression(depth: number, item: boolean): Expr {
  const pick = depth > 3 ? random(4) : random(10);
  if (pick === 0)
    return { kind: "const", value: BigInt(random(2000) - 1000) * (random(9) ? 1n : 10n ** 12n) };
  if (pick === 1) return item ? { kind: "item" } : { kind: "field", field: 0 };
  if (pick === 2) return { kind: "field", field: [0, 1, 3][random(3)] };
  if (pick === 3)
    return { kind: (["sum", "count", "smallest", "largest"] as const)[random(4)], field: 2 };
  if (pick === 4) return { kind: random(2) ? "floor" : "ceil", of: expression(depth + 1, item) };
  return {
    kind: (["+", "-", "*", "/", "min", "max"] as const)[random(6)],
    left: expression(depth + 1, item),
    right: expression(depth + 1, item),
  };
}

test("printing and parsing again gives the same formula", () => {
  let done = 0;
  while (done < 3000) {
    const item = random(2) === 1;
    const expr = expression(0, item);
    const text = printFormula(expr, names);
    if (text.length > 300) continue;
    let parsed: Expr;
    try {
      parsed = parseFormula(text, fields, item);
    } catch (error) {
      assert.match((error as Error).message, /too complex/, text);
      continue;
    }
    assert.deepEqual(parsed, expr, text);
    done++;
  }
});

const f = (text: string, item = false) => parseFormula(text, fields, item);
const number: Plan = {
  about: "Delivery fees.\nFree for big orders ✓",
  fields: [
    { name: "order total", min: 0n, max: 1_000_000n },
    { name: "order", min: -5n, max: 5n },
    { name: "prices", min: 1n, max: 500n, items: { min: 0, max: 20 } },
    { name: "weight", min: 1n, max: 9_223_372_036_854_775_807n },
  ],
  answerName: "delivery fee",
  answer: {
    kind: "number",
    rules: [{ when: [{ op: ">=", left: f("order total"), right: f("5000") }], then: f("0") }],
    otherwise: f("500 + weight * 2 / 3"),
    round: "nearest",
  },
  cases: [
    [{ field: 0, spec: { min: 5000n, max: 5000n } }],
    [
      { field: 0, spec: { min: 1n, max: 9n } },
      { field: 2, spec: { min: 1n, max: 3n, items: { min: 0, max: 20 } } },
    ],
    [{ field: 2, spec: { min: 1n, max: 500n, items: { min: 0, max: 0 } } }],
  ],
};
const list: Plan = {
  ...number,
  answer: {
    kind: "list",
    from: 2,
    keep: [{ op: ">=", than: f("10") }],
    change: { to: f("item * 90 / 100", true), round: "down" },
    unique: true,
    order: "up",
    first: f("3"),
  },
};
const split: Plan = { ...number, answer: { kind: "split", total: 0, weights: 2 }, cases: [] };
const bare: Plan = {
  ...list,
  answer: { kind: "list", from: 2, keep: [], unique: false, order: "given" },
};

/** Random bytes around the two slots, standing in for the real module. */
const template = (() => {
  const noise = () => Array.from({ length: 300 }, () => random(256));
  const slot = (magic: string, size: number) => [
    ...Buffer.from(magic),
    ...new Array<number>(size - 8).fill(0),
  ];
  return Uint8Array.from([
    ...noise(),
    ...slot("GLPLAN01", SLOT),
    ...noise(),
    ...slot("GLMEMO01", 41),
    ...noise(),
  ]);
})();

test("a plan of each kind survives the round trip", () => {
  for (const plan of [number, list, split, bare]) {
    assert.deepEqual(decodePlan(encodePlan(plan)), plan);
    const suite = writePlan(template, plan);
    assert.equal(suite.length, template.length);
    assert.deepEqual(readPlan(template, suite), plan);
    // Patching a patched module replaces the plan completely.
    assert.deepEqual(writePlan(writePlan(template, number), plan), suite);
  }
});

test("decoding is strict", () => {
  for (const plan of [number, list, split]) {
    const payload = encodePlan(plan);
    for (let length = 0; length < payload.length; length++)
      assert.throws(() => decodePlan(payload.subarray(0, length)));
    assert.throws(() => decodePlan(Uint8Array.from([...payload, 0])));

    const suite = writePlan(template, plan);
    const start = 300 + 8;
    for (let i = 0; i < payload.length + 6; i++)
      for (let value = 0; value < 256; value++) {
        if (suite[start + i] === value) continue;
        const changed = suite.slice();
        changed[start + i] = value;
        const read = readPlan(template, changed);
        if (read) assert.deepEqual(writePlan(template, read), changed);
      }
  }
});

test("only the untouched engine is a guided suite", () => {
  const suite = writePlan(template, number);
  for (const at of [0, 299, 300, 300 + SLOT - 1, 300 + SLOT, suite.length - 1]) {
    const changed = suite.slice();
    changed[at] ^= 1;
    assert.equal(readPlan(template, changed), null, `byte ${at}`);
  }
  assert.equal(readPlan(template, suite.subarray(1)), null);
  assert.equal(readPlan(template, Uint8Array.from([...suite, 0])), null);
  assert.equal(readPlan(template, template), null);
  assert.equal(readPlan(new Uint8Array(10), suite), null);
});

test("plans that break the format are refused", () => {
  const broken: [string, Plan][] = [
    [
      "item outside change",
      { ...list, answer: { ...list.answer, first: { kind: "item" } } as never },
    ],
    ["sum of a number", { ...split, answer: { kind: "split", total: 2, weights: 2 } }],
    ["no fields", { ...split, fields: [], answer: { kind: "split", total: 0, weights: 0 } }],
    [
      "101 items",
      { ...split, fields: [{ name: "a", min: 0n, max: 1n, items: { min: 0, max: 101 } }] },
    ],
    ["65 cases", { ...number, cases: new Array(65).fill([]) }],
    ["fields out of order", { ...number, cases: [[number.cases[1][1], number.cases[1][0]]] }],
  ];
  for (const [what, plan] of broken) assert.throws(() => decodePlan(encodePlan(plan)), what);
  assert.throws(() => encodePlan({ ...number, about: "x".repeat(SLOT) }), {
    message: "This plan is too long. Shorten the description or remove rules.",
  });
  assert.throws(() => encodePlan({ ...number, about: "GLMEMO01" }), /cannot contain/);
  assert.throws(() => writePlan(new Uint8Array(SLOT), number), /exactly one GLPLAN01/);
  assert.throws(
    () => writePlan(Uint8Array.from([...template, ...template]), number),
    /exactly one/,
  );
});

test("memory and values", () => {
  const seed = new Uint8Array(32).fill(7);
  const memory = writeMemory(template, seed, 16);
  const at = Buffer.from(memory).indexOf("GLMEMO01");
  assert.deepEqual([...memory.subarray(at + 8, at + 41)], [16, ...seed]);
  assert.throws(() => writeMemory(template, seed, 0));
  assert.throws(() => writeMemory(template, seed, 256));
  assert.throws(() => writeMemory(template, seed.subarray(1), 1));

  const values: Value[] = [-1n, [3n, -(2n ** 63n)], []];
  const bytes = encodeValues(values);
  assert.equal(bytes.length, 40);
  assert.deepEqual(decodeValues(bytes, ["number", "list", "list"]), values);
  assert.throws(() => decodeValues(bytes, ["number", "list"]));
  assert.throws(() => decodeValues(bytes.subarray(1), ["number", "list", "list"]));
  assert.throws(() => decodeValues(encodeValues([-1n]), ["list"]));
  assert.throws(() => encodeValues([2n ** 63n]));
});

test("plans read as plain English", () => {
  assert.equal(formatValue(-1234567n), "-1,234,567");
  assert.equal(formatValue([1n, 2000n]), "[1, 2,000]");
  assert.equal(formatValue([]), "empty list");
  assert.equal(describeField(number.fields[0]), "a whole number from 0 to 1,000,000");
  assert.equal(
    describeField(number.fields[2]),
    "a list of 0 to 20 whole numbers, each from 1 to 500",
  );
  assert.deepEqual(describeRules(number), [
    "When order total is at least 5,000, delivery fee is 0.",
    "Otherwise, delivery fee is 500 + weight * 2 / 3.",
    "If delivery fee is not a whole number, it is rounded to the nearest whole number, with halves going up.",
  ]);
  assert.deepEqual(describeRules(list), [
    "Start with prices.",
    "Keep only items that are at least 10.",
    "Change each item to item * 90 / 100, rounded down.",
    "Remove repeats and keep the first of each.",
    "Sort from low to high.",
    "Keep the first 3.",
  ]);
  assert.equal(describeRules(split)[1], "The shares add up to exactly order total.");
  assert.equal(
    describeCase(number, 0),
    "order total is 5,000; order is random; prices is random; weight is random",
  );
  assert.equal(
    describeCase(number, 1),
    "order total is from 1 to 9; order is random; prices has 0 to 20 items, each from 1 to 3; weight is random",
  );
  assert.match(describeCase(number, 2), /prices is empty/);
  assert.equal(describeCase(number, 3), "Everything is random");
});

const hostile: Plan = {
  ...number,
  about: "a\nfn evil() {}\r\nb\rc\u2028d\u2029e\u0000f\u202eg */ h\u0085i",
  answerName: "fee\n#![no_std]",
  fields: ["fn", "Fn", "self", "2 many\n}", "🎉", "answer"].map((name) => ({
    name,
    min: 0n,
    max: 1n,
  })),
  answer: {
    kind: "number",
    rules: [],
    otherwise: { kind: "field", field: 3 },
    round: "down",
  },
  cases: [],
};

test("starter code keeps client text inside comments", () => {
  const code = starterCode(hostile);
  assert.doesNotMatch(code, /[\r\u0000\u0085\u2028\u2029\u202e]/);
  for (const line of code.split("\n"))
    if (/evil|no_std/.test(line)) assert.ok(line.startsWith("// "), line);
  assert.match(
    code,
    /^fn answer\(fn_value: i64, fn_value_2: i64, self_value: i64, input_2_many: i64, input_5: i64, answer: i64\) -> i64 \{$/m,
  );
});

// rustc names the folder of a target even when that target is not installed.
const target = spawnSync(
  "rustc",
  ["--print", "target-libdir", "--target", "wasm32-unknown-unknown"],
  { encoding: "utf8" },
);
const hasRust = target.status === 0 && existsSync(target.stdout.trim());

test(
  "starter code builds and reads its inputs",
  { skip: !hasRust && "no rustc with the wasm32 target" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "guided-"));
    try {
      const build = (code: string) => {
        writeFileSync(join(dir, "solution.rs"), code);
        execFileSync(
          "rustc",
          [
            ..."--edition 2021 --crate-type cdylib --target wasm32-unknown-unknown".split(" "),
            ..."-C opt-level=s -C strip=symbols -C panic=abort -D warnings solution.rs".split(" "),
          ],
          { cwd: dir, env: process.env, stdio: "pipe" },
        );
        const wasm = readFileSync(join(dir, "solution.wasm"));
        // The contract refuses a sealed solution over 16 KiB.
        assert.ok(wasm.length < 16 * 1024 - 100, `${wasm.length} bytes`);
        return wasm;
      };
      build(starterCode(hostile));
      const inputs: Value[] = [1n, 2n, [3n, 4n], 5n];
      assert.equal(await answerFor(build(starterCode(number)), number, inputs), 0n);
      // Echoing the list shows that both directions of the plumbing work.
      const echo = build(starterCode(list).replace("Vec::new()", "prices.to_vec()"));
      assert.deepEqual(await answerFor(echo, list, inputs), [3n, 4n]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

const built = (name: string) => new URL(`../../examples/wasm/${name}.wasm`, import.meta.url);
const missing =
  !(existsSync(built("guided_suite")) && existsSync(built("guided_solution"))) &&
  "guided wasm modules are not built yet";

test("the real modules agree with the runner", { skip: missing }, async () => {
  const seed = new Uint8Array(32).fill(9);
  const inputs = number.fields.map((field) => ({ ...field, max: field.items ? 500n : 1000n }));
  inputs[0].min = inputs[3].min = 1n;
  const shares: Plan = {
    ...split,
    fields: inputs.map((field, i) => (i === 2 ? { ...field, items: { min: 1, max: 20 } } : field)),
  };
  for (const plan of [{ ...number, fields: inputs }, { ...list, fields: inputs }, shares]) {
    const suite = writePlan(readFileSync(built("guided_suite")), plan);
    const solution = writePlan(readFileSync(built("guided_solution")), plan);
    const examples = await previewCases(suite, solution, plan, seed, 12);
    assert.equal(examples.length, 12);
    for (const { inputs, answer } of examples)
      assert.deepEqual(await answerFor(solution, plan, inputs), answer);
    assert.ok(runSuite(suite, solution, seed, 12, 10_000_000n) > 0n);
    if (plan.answer.kind === "number") assert.equal(examples[0].inputs[0], 5000n);
  }
});
