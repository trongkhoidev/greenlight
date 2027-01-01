import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runSuite } from "../agent/core";
import { evaluate, planCases } from "../lib/guided/cases";
import { encodePlan, writePlan } from "../lib/guided/codec";
import { answerFor } from "../lib/guided/engine";
import { runEvidence, type Check } from "../lib/guided/evidence";
import { aiPrompt, parseDraft } from "../lib/guided/ai";
import { EXAMPLES } from "../lib/guided/examples";
import { buildPlan, countCases, reviewPlan } from "../lib/guided/review";
import type { Case, Draft, Expr, Op, Plan, Round, Value } from "../lib/guided/types";
import { wrongPlans } from "../lib/guided/wrong";

// A seeded generator, so that a failure can be repeated.
let state = 12345;
const below = (limit: number) => {
  state = (state * 48271) % 2147483647;
  return state % limit;
};
const between = (low: bigint, high: bigint) => low + BigInt(below(Number(high - low) + 1));
const bytes = (n: number) => Uint8Array.from({ length: n }, () => below(256));

const number = (name: string, min: string, max: string): Draft["fields"][number] => ({
  name,
  kind: "number",
  min,
  max,
  minItems: "",
  maxItems: "",
});
const list = (name: string, min: string, max: string, minItems = "0", maxItems = "20") => ({
  ...number(name, min, max),
  kind: "list" as const,
  minItems,
  maxItems,
});
const draft = (parts: Partial<Draft>): Draft => ({
  about: "",
  fields: [number("order total", "0", "100,000"), number("weight", "1", "30")],
  answerName: "delivery fee",
  answer: "number",
  round: "",
  number: { rules: [], otherwise: "" },
  list: { from: "", keep: [], change: "", unique: false, order: "given", first: "" },
  split: { total: "", weights: "" },
  ...parts,
});
const when = (left: string, op: Op, right: string) => ({ left, op, right });

const DRAFTS = {
  fee: draft({
    number: {
      rules: [{ when: [when("order total", ">=", "5000")], then: "0" }],
      otherwise: "500 + weight * 2",
    },
  }),
  discount: draft({
    fields: [number("price", "1", "50000"), number("quantity", "1", "100")],
    answerName: "cost",
    round: "down",
    number: {
      rules: [{ when: [when("quantity", ">=", "10")], then: "price * quantity * 9 / 10" }],
      otherwise: "price * quantity",
    },
  }),
  two: draft({
    fields: [number("distance", "0", "500"), number("weight", "1", "50")],
    number: {
      rules: [
        {
          when: [when("distance", ">", "100"), when("weight", ">", "20")],
          then: "distance * 3 + weight",
        },
        { when: [when("distance", ">", "100")], then: "distance * 2" },
      ],
      otherwise: "100",
    },
  }),
  product: draft({
    fields: [number("width", "1", "100"), number("height", "1", "100")],
    number: {
      rules: [{ when: [when("width * height", ">=", "2500")], then: "width * height * 2" }],
      otherwise: "width + height",
    },
  }),
  readings: draft({
    fields: [list("readings", "-100", "1000")],
    answer: "list",
    list: {
      from: "readings",
      keep: [{ op: ">=", than: "0" }],
      change: "item * 2",
      unique: true,
      order: "up",
      first: "10",
    },
  }),
  split: draft({
    fields: [number("pot", "0", "1000000"), list("shares", "1", "100", "1", "10")],
    answer: "split",
    split: { total: "pot", weights: "shares" },
  }),
};

function build(d: Draft): Plan {
  const { plan, problems } = buildPlan(d);
  assert.deepEqual(problems, []);
  return plan!;
}

/** Inputs for one case, drawn as the suite draws them but from the test's generator. */
function draw(plan: Plan, narrowed: Case = []): Value[] {
  return plan.fields.map((field, i) => {
    const spec = narrowed.find((n) => n.field === i)?.spec ?? field;
    const one = () => between(spec.min, spec.max);
    if (!spec.items) return one();
    const length = spec.items.min + below(spec.items.max - spec.items.min + 1);
    return Array.from({ length }, one);
  });
}

test("a form becomes a plan with exact numbers", () => {
  const plan = build(DRAFTS.fee);
  assert.deepEqual(plan.fields[0], { name: "order total", min: 0n, max: 100000n });
  assert.equal(plan.answer.kind === "number" && plan.answer.round, "down");
  assert.equal(evaluate(plan, [4999n, 3n]).answer, 506n);
  assert.deepEqual(evaluate(plan, [5000n, 3n]), { answer: 0n, rule: 0 });
  const { special, recommended } = countCases(plan);
  assert.equal(special, plan.cases.length);
  assert.equal(recommended, Math.max(16, special + 8));
  for (const name of Object.keys(DRAFTS) as (keyof typeof DRAFTS)[]) build(DRAFTS[name]);
});

test("every mistake in the form is named where it is", () => {
  const fee = DRAFTS.fee;
  const rule = (op: Op, right: string, then = "0", otherwise = fee.number.otherwise) => ({
    number: { rules: [{ when: [when("order total", op, right)], then }], otherwise },
  });
  const fields = (...changed: Draft["fields"]) => ({ fields: changed });
  const [total, weight] = fee.fields;
  const readings = DRAFTS.readings;
  const split = DRAFTS.split;
  const cases: [Draft, Partial<Draft>, string, RegExp][] = [
    [fee, { about: "x".repeat(401) }, "about", /at most 400/],
    [fee, fields(), "fields", /at least one input/],
    [fee, fields(...Array(7).fill(total)), "fields", /at most 6/],
    [fee, fields({ ...total, name: "2nd" }, weight), "fields.0.name", /Start with a letter/],
    [fee, fields({ ...total, name: "a".repeat(31) }, weight), "fields.0.name", /at most 30/],
    [fee, fields({ ...total, name: "Sum" }, weight), "fields.0.name", /already means/],
    [fee, fields(total, { ...weight, name: "Order Total" }), "fields.1.name", /used twice/],
    [fee, { answerName: "Weight" }, "answerName", /used twice/],
    [fee, { answerName: " " }, "answerName", /name/],
    [fee, fields({ ...total, min: "1.5" }, weight), "fields.0.min", /whole number/],
    [fee, fields(total, { ...weight, max: "1,00" }), "fields.1.max", /whole number/],
    [fee, fields(total, { ...weight, max: "2000000000000" }), "fields.1.max", /between/],
    [fee, fields(total, { ...weight, max: "0" }), "fields.1.max", /below the smallest/],
    [readings, fields(list("readings", "0", "9", "0", "101")), "fields.0.maxItems", /0 to 100/],
    [readings, fields(list("readings", "0", "9", "5", "4")), "fields.0.maxItems", /below/],
    [readings, fields(list("readings", "0", "9", "0", "0")), "fields.0.maxItems", /at least 1/],
    [fee, rule(">=", "nothing"), "number.rules.0.when.0.right", /Unknown word/],
    [fee, rule(">=", "5000", ""), "number.rules.0.then", /Write a number/],
    [
      fee,
      { number: { rules: [{ when: [], then: "0" }], otherwise: "order total + weight" } },
      "number.rules.0",
      /condition/,
    ],
    [fee, rule(">=", "5000", "order total / 3"), "round", /Choose how to round/],
    [
      fee,
      { round: "down", ...rule(">=", "5000", "1 / (weight - 5)") },
      "number.rules.0.then",
      /weight - 5 can be zero, and nothing can be divided by zero/,
    ],
    [
      fee,
      rule(">=", "5000", "0", "order total * order total * order total * order total + weight"),
      "number.otherwise",
      /too large to be exact/,
    ],
    [fee, rule(">=", "200000"), "number.rules.0", /found no input for this rule/],
    [fee, rule(">=", "0", "weight"), "number.otherwise", /already cover every input/],
    [
      fee,
      fields(total, { ...weight, name: "weight" }, number("spare", "0", "1")),
      "unused.2",
      /spare is not used/,
    ],
    [fee, rule(">=", "1", "1", "2"), "unused.1", /not used/],
    [
      fee,
      { number: { rules: [], otherwise: "7" } },
      "number.otherwise",
      /does not depend on any input/,
    ],
    [
      fee,
      fields({ ...total, min: "9000", max: "9000" }, { ...weight, min: "2", max: "2" }),
      "fields.0.max",
      /No input can change/,
    ],
    [
      DRAFTS.readings,
      { list: { ...readings.list, first: "largest(readings)" } },
      "list.first",
      /needs a list with at least one item/,
    ],
    [readings, { list: { ...readings.list, from: "nothing" } }, "list.from", /list input/],
    [readings, { list: { ...readings.list, change: "item / 2" } }, "round", /round/],
    [
      readings,
      { list: { ...readings.list, keep: [{ op: ">", than: "item" }] } },
      "list.keep.0.than",
      /item/,
    ],
    [split, { split: { total: "shares", weights: "shares" } }, "split.total", /number input/],
    [split, { split: { total: "pot", weights: "pot" } }, "split.weights", /list input/],
    [split, fields(number("pot", "-1", "9"), split.fields[1]), "split.total", /cannot be below 0/],
    [split, fields(split.fields[0], list("shares", "0", "9", "1")), "split.weights", /at least 1/],
    [split, fields(split.fields[0], list("shares", "1", "9", "0")), "split.weights", /at least 1/],
    [
      split,
      fields(number("pot", "0", "1000000000000"), list("shares", "1", "1000000000000", "1")),
      "split.total",
      /too large/,
    ],
  ];
  for (const [base, change, where, text] of cases) {
    const { plan, problems } = buildPlan({ ...base, ...change });
    const found = problems.find((p) => p.where === where);
    assert.ok(found, `${where} ${text} missing from ${JSON.stringify(problems)}`);
    assert.match(found.text, text);
    assert.equal(plan, undefined);
  }
  const all = buildPlan({ ...fee, answerName: "", ...fields({ ...total, min: "x" }, weight) });
  assert.deepEqual(all.problems.map((p) => p.where).sort(), ["answerName", "fields.0.min"]);
});

test("a rule that only a single point reaches counts as reached", () => {
  build(
    draft({
      fields: [number("a", "0", "1,000,000,000,000"), number("b", "0", "1000000")],
      number: {
        rules: [
          { when: [when("a", "<", "777")], then: "1" },
          { when: [when("a", "<=", "777")], then: "2" },
          { when: [when("a", "=", "123456789"), when("b", "=", "4242")], then: "3" },
        ],
        otherwise: "b",
      },
    }),
  );
});

test("a hostile plan is refused without crashing or hanging", () => {
  const good = build(DRAFTS.fee);
  assert.deepEqual(reviewPlan(good), []);
  const otherwise = (e: Expr): Plan => ({
    ...good,
    answer: { kind: "number", rules: [], otherwise: e, round: "down" },
  });
  const weight: Expr = { kind: "field", field: 1 };
  let deep: Expr = weight;
  for (let i = 0; i < 100_000; i++) deep = { kind: "+", left: deep, right: weight };
  let squared: Expr = weight;
  for (let i = 0; i < 7; i++) squared = { kind: "*", left: squared, right: squared };
  const hostile: Plan[] = [
    otherwise(deep),
    otherwise(squared),
    otherwise({ kind: "const", value: 1n << 100_000n }),
    otherwise({ kind: "field", field: 99 }),
    otherwise({ kind: "sum", field: 0 }),
    otherwise({ kind: "item" }),
    otherwise({ kind: "nonsense" } as unknown as Expr),
    { ...good, fields: Array(1_000_000).fill(good.fields[0]) },
    { ...good, cases: Array(1_000_000).fill([]) },
    { ...good, cases: [[{ field: 5, spec: { min: 0n, max: 0n } }]] },
    { ...good, cases: [[{ field: 0, spec: { min: -1n, max: 0n } }]] },
    { ...good, about: "x".repeat(10_000) },
    { ...good, answer: { ...good.answer, round: "sideways" } as unknown as Plan["answer"] },
    { ...good, fields: null as unknown as Plan["fields"] },
    {
      ...good,
      answer: {
        kind: "number",
        rules: Array(1_000_000).fill({ when: [], then: weight }),
        otherwise: weight,
        round: "down",
      },
    },
  ];
  const started = Date.now();
  for (const plan of hostile) assert.notDeepEqual(reviewPlan(plan), []);
  assert.ok(Date.now() - started < 5000);
});

test("the special cases are stable, inside the ranges and on both sides of each limit", () => {
  for (const d of Object.values(DRAFTS)) {
    const plan = build(d);
    assert.deepEqual(planCases(plan), plan.cases);
    assert.ok(plan.cases.length > 0 && plan.cases.length <= 24);
    assert.equal(
      new Set(plan.cases.map((c) => String(encodePlan({ ...plan, cases: [c] })))).size,
      plan.cases.length,
    );
    assert.deepEqual(reviewPlan(plan), []);
  }

  /** The rule that decides a case, whatever the random fields turn out to be. */
  const decides = (plan: Plan, narrowed: Case) => {
    const rules = new Set(
      Array.from({ length: 200 }, () => evaluate(plan, draw(plan, narrowed)).rule),
    );
    return rules.size === 1 ? [...rules][0] : undefined;
  };
  const fixed = (plan: Plan, values: Record<number, bigint>) =>
    plan.cases.find((c) =>
      Object.entries(values).every(([field, v]) =>
        c.some((n) => n.field === Number(field) && n.spec.min === v && n.spec.max === v),
      ),
    );
  const sides = (d: Draft, expected: [Record<number, bigint>, number][]) => {
    const plan = build(d);
    for (const [values, rule] of expected) {
      const found = fixed(plan, values);
      assert.ok(found, `no case with ${Object.values(values)}`);
      assert.equal(decides(plan, found), rule);
    }
  };
  sides(DRAFTS.fee, [
    [{ 0: 4999n }, 1],
    [{ 0: 5000n }, 0],
  ]);
  sides(DRAFTS.discount, [
    [{ 1: 9n }, 1],
    [{ 1: 10n }, 0],
  ]);
  const two = build(DRAFTS.two);
  const decisions = two.cases.map((c) => decides(two, c));
  for (const rule of [0, 1, 2]) assert.ok(decisions.includes(rule));
  const points = two.cases.filter(
    (c) => c.length === 2 && c.every((n) => n.spec.min === n.spec.max),
  );
  const has = (distance: (d: bigint) => boolean, weight: (w: bigint) => boolean) =>
    points.some((c) => distance(c[0].spec.min) && weight(c[1].spec.min));
  assert.ok(
    has(
      (d) => d === 101n,
      (w) => w > 20n,
    ),
  );
  assert.ok(
    has(
      (d) => d === 100n,
      (w) => w > 20n,
    ),
  );
  assert.ok(
    has(
      (d) => d > 100n,
      (w) => w === 21n,
    ),
  );
  assert.ok(
    has(
      (d) => d > 100n,
      (w) => w === 20n,
    ),
  );

  const product = build(DRAFTS.product);
  const areas = product.cases
    .filter((c) => c.length === 2 && c.every((n) => n.spec.min === n.spec.max))
    .map((c) => c.map((n) => n.spec.min));
  assert.ok(
    areas.some(
      ([w, h]) =>
        w * h >= 2500n &&
        areas.some(([x, y]) => x * y < 2500n && (x - w) ** 2n + (y - h) ** 2n === 1n),
    ),
  );
});

test("no wrong solution is a copy of the original", () => {
  for (const d of Object.values(DRAFTS)) {
    const plan = build(d);
    const wrong = wrongPlans(plan);
    assert.ok(wrong.length > 0 && wrong.length <= 16);
    const seen = new Set([String(encodePlan({ ...plan, cases: [] }))]);
    for (const { plan: changed } of wrong) {
      assert.deepEqual(changed.cases, []);
      assert.deepEqual(changed.fields, plan.fields);
      seen.add(String(encodePlan(changed)));
    }
    assert.equal(seen.size, wrong.length + 1);
  }
  assert.deepEqual(
    wrongPlans(build(DRAFTS.fee)).map((w) => w.label),
    [
      "Always answers 0",
      "Ignores the rule “When order total is at least 5,000”",
      "Gets the limit wrong in “When order total is at least 5,000” by treating exactly 5,000 the other way",
      "Ignores order total",
      "Ignores weight",
      "Answers one too many",
    ],
  );
});

const wasm = (name: string) =>
  readFileSync(new URL(`../../examples/wasm/${name}.wasm`, import.meta.url));

test("the real suite passes the reference and catches every wrong solution", async () => {
  for (const [name, d] of Object.entries(DRAFTS)) {
    const plan = build(d);
    const checks: Check[] = [];
    for await (const check of runEvidence({
      runSuite,
      suite: wasm("guided_suite"),
      solution: wasm("guided_solution"),
      plan,
      cases: countCases(plan).recommended,
      fuel: 1_000_000n,
      random: bytes,
    }))
      checks.push(check);
    assert.equal(checks.length, wrongPlans(plan).length + 2);
    for (const { label, right, runs, caught, failed } of checks)
      assert.deepEqual(
        { label, runs, caught, failed },
        { label, runs: 20, caught: right ? 0 : 20, failed: undefined },
        name,
      );
  }
});

test("another error is reported and is not counted as caught", async () => {
  const plan = build(DRAFTS.fee);
  let calls = 0;
  const checks: Check[] = [];
  for await (const check of runEvidence({
    runSuite: () => {
      if (++calls > 2) throw new Error("Case 1 crashed or ran out of fuel");
      throw new Error("Case 3 gave a wrong answer");
    },
    suite: wasm("guided_suite"),
    solution: wasm("guided_solution"),
    plan,
    cases: 16,
    fuel: 1n,
  }))
    checks.push(check);
  assert.deepEqual([checks[0].runs, checks[0].caught], [2, 2]);
  for (const check of checks) assert.equal(check.failed, "Case 1 crashed or ran out of fuel");
  assert.equal(checks[1].caught, 0);
});

const pickOf = <T>(items: readonly T[]) => items[below(items.length)];

/** A random plan of one of the three kinds. Some are refused by the review. */
function randomPlan(): Plan {
  const small = () => between(-20n, 20n);
  const fields = Array.from({ length: 1 + below(3) }, (_, i): Plan["fields"][number] => {
    const min = pickOf([small(), -1_000_000n, 0n, 1n]);
    const max = min + pickOf([0n, 1n, 3n, 10n, 1000n]);
    const fewest = below(3);
    return {
      name: `input ${"abc"[i]}`,
      min,
      max,
      ...(below(2) && { items: { min: fewest, max: fewest + 1 + below(6) } }),
    };
  });
  const numbers = fields.flatMap((f, i) => (f.items ? [] : [i]));
  const lists = fields.flatMap((f, i) => (f.items ? [i] : []));
  function expr(depth: number, item: boolean): Expr {
    if (depth > 2 || below(3) === 0) {
      const leaves: Expr[] = [{ kind: "const", value: small() }];
      for (const field of numbers) leaves.push({ kind: "field", field });
      for (const field of lists)
        for (const kind of ["sum", "count", "smallest", "largest"] as const)
          leaves.push({ kind, field });
      if (item) leaves.push({ kind: "item" }, { kind: "item" });
      return pickOf(leaves);
    }
    const kind = pickOf(["+", "-", "*", "/", "min", "max", "floor", "ceil"] as const);
    if (kind === "floor" || kind === "ceil") return { kind, of: expr(depth + 1, item) };
    return { kind, left: expr(depth + 1, item), right: expr(depth + 1, item) };
  }
  const op = () => pickOf(["<", "<=", ">", ">=", "=", "!="] as const);
  const round = () => pickOf<Round>(["down", "up", "nearest"]);
  const base = { about: "", fields, answerName: "result", cases: [] };
  if (lists.length && below(2)) {
    const from = pickOf(lists);
    if (numbers.length && below(3) === 0)
      return { ...base, answer: { kind: "split", total: pickOf(numbers), weights: from } };
    return {
      ...base,
      answer: {
        kind: "list",
        from,
        keep: Array.from({ length: below(3) }, () => ({ op: op(), than: expr(1, false) })),
        ...(below(2) && { change: { to: expr(0, true), round: round() } }),
        unique: below(2) === 1,
        order: pickOf(["given", "up", "down"] as const),
        ...(below(2) && { first: expr(1, false) }),
      },
    };
  }
  const rules = Array.from({ length: below(4) }, () => ({
    when: Array.from({ length: 1 + below(2) }, () => ({
      op: op(),
      left: expr(1, false),
      right: expr(1, false),
    })),
    then: expr(0, false),
  }));
  return { ...base, answer: { kind: "number", rules, otherwise: expr(0, false), round: round() } };
}

test("the exact evaluator agrees with the solution module", async () => {
  const template = wasm("guided_solution");
  const kinds = new Map<string, number>();
  let compared = 0;
  for (let tried = 0; compared < 4000 && tried < 5000; tried++) {
    const plan = randomPlan();
    // Only the problems that make an answer wrong or impossible matter here.
    const problems = reviewPlan(plan).filter(
      (p) => !/is not used|reaches this|already cover|does not depend|can change/.test(p.text),
    );
    if (problems.length) continue;
    const solution = writePlan(template, plan);
    const narrowed = planCases(plan);
    for (let i = 0; i < 20; i++) {
      const inputs = draw(plan, narrowed[i]);
      assert.deepEqual(
        await answerFor(solution, plan, inputs),
        evaluate(plan, inputs).answer,
        `${JSON.stringify({ plan, inputs }, (_, v) => (typeof v === "bigint" ? `${v}` : v))}`,
      );
      compared++;
    }
    kinds.set(plan.answer.kind, (kinds.get(plan.answer.kind) ?? 0) + 1);
  }
  assert.ok(compared >= 4000, `only ${compared}`);
  assert.equal(kinds.size, 3);
});

test("the examples and the AI reply format pass the same review", () => {
  for (const { id, draft } of EXAMPLES) {
    const reply = "```json\n" + JSON.stringify(draft) + "\n```";
    assert.deepEqual(parseDraft(reply), draft);
    assert.deepEqual(buildPlan(parseDraft(reply)).problems, [], id);
  }
  const { draft } = EXAMPLES[0];
  for (const bad of [
    "Sure! Here is your form",
    "[]",
    "{}",
    JSON.stringify({ ...draft, extra: 1 }),
    JSON.stringify({ ...draft, fields: [] }),
    JSON.stringify({ ...draft, answer: "code" }),
    JSON.stringify({ ...draft, answerName: 5 }),
    JSON.stringify({ ...draft, fields: Array(7).fill(draft.fields[0]) }),
  ])
    assert.throws(() => parseDraft(bad), Error, bad);
  assert.match(aiPrompt("a discount"), /a discount/);
});

test("rounding has special cases that tell every other way to round apart", () => {
  const draft = structuredClone(EXAMPLES[1].draft);
  for (const round of ["down", "up", "nearest"] as const) {
    const { plan } = buildPlan({ ...draft, round });
    assert.ok(plan?.answer.kind === "number");
    const points = plan.cases
      .filter((one) => one.length === 2 && one.every(({ spec }) => spec.min === spec.max))
      .map((one) => one.map(({ spec }) => spec.min));
    const { answer } = plan;
    for (const other of (["down", "up", "nearest"] as const).filter((way) => way !== round))
      assert.ok(
        points.some(
          (point) =>
            evaluate(plan, point).answer !==
            evaluate({ ...plan, answer: { ...answer, round: other } }, point).answer,
        ),
        `${round} against ${other}`,
      );
  }
});

test("limits that move with the inputs still get a case exactly on them", async () => {
  const field = (name: string, kind: "number" | "list", max: string, maxItems = "20") => ({
    name,
    kind,
    min: "0",
    max,
    minItems: "1",
    maxItems,
  });
  const keepers = (fields: Draft["fields"], keep: Draft["list"]["keep"]): Draft => ({
    ...EXAMPLES[2].draft,
    fields,
    list: { from: "a", keep, change: "", unique: false, order: "given", first: "" },
  });
  const a = field("a", "list", "1000000");
  const drafts = [
    keepers([a], [{ op: ">=", than: "largest(a) / 2" }]),
    keepers([a, field("x", "number", "1000")], [{ op: "<=", than: "smallest(a) + x" }]),
    keepers(
      [a, field("x", "number", "1000000"), field("y", "number", "1000000")],
      [
        { op: ">=", than: "x" },
        { op: "<=", than: "y" },
      ],
    ),
  ];
  for (const draft of drafts) {
    const { plan, problems } = buildPlan(draft);
    assert.ok(plan, JSON.stringify(problems));
    const { recommended } = countCases(plan);
    const checks: Check[] = [];
    for await (const check of runEvidence({
      runSuite,
      suite: wasm("guided_suite"),
      solution: wasm("guided_solution"),
      plan,
      cases: recommended,
      fuel: 1_000_000n,
      random: bytes,
    }))
      checks.push(check);
    for (const { label, right, caught, runs } of checks)
      assert.equal(caught, right ? 0 : runs, `${draft.list.keep[0].than}: ${label}`);
  }
});

test("many rules do not push out empty lists, and halves are tried", () => {
  const list = { kind: "list" as const, min: "0", max: "1000", minItems: "0", maxItems: "100" };
  const number = { ...list, kind: "number" as const };
  const crowded = buildPlan({
    ...EXAMPLES[0].draft,
    fields: [
      { ...number, name: "x", max: "10000" },
      { ...number, name: "y", max: "100" },
      { ...list, name: "a" },
    ],
    number: {
      rules: [1, 2, 3, 4, 5, 6].map((k) => ({
        when: [
          { left: "x", op: ">=" as const, right: String(7000 - k * 1000) },
          { left: "y", op: ">=" as const, right: String(k * 10) },
        ],
        then: `${k} + sum(a)`,
      })),
      otherwise: "sum(a)",
    },
  }).plan!;
  assert.ok(crowded.cases.some((one) => one.some(({ spec }) => spec.items?.max === 0)));
  assert.ok(crowded.cases.length <= 32);

  const { plan } = buildPlan({
    ...EXAMPLES[0].draft,
    fields: [{ ...number, name: "x", max: "1000000" }],
    round: "nearest",
    number: { rules: [], otherwise: "x / 1000" },
  });
  assert.ok(
    plan!.cases.some(([one]) => one.spec.min === one.spec.max && one.spec.min % 1000n === 500n),
  );
});

test("mistakes found by review stay caught", async () => {
  const number = (name: string, max: string) => ({ ...EXAMPLES[0].draft.fields[0], name, max });
  const list = (name: string, max: string) => ({
    ...EXAMPLES[2].draft.fields[0],
    name,
    min: "0",
    max,
  });
  const empty = { change: "", unique: false, order: "given" as const, first: "" };
  const between = (name: string, then: string) => ({
    when: [
      { left: name, op: ">=" as const, right: "400" },
      { left: name, op: "<=" as const, right: "500" },
    ],
    then,
  });
  const drafts: Record<string, Draft> = {
    repeats: {
      ...EXAMPLES[2].draft,
      fields: [list("a", "1000000"), number("x", "1000000")],
      list: { ...empty, from: "a", keep: [{ op: "<", than: "x" }] },
    },
    "is not": {
      ...EXAMPLES[0].draft,
      fields: [number("a", "1000000"), number("b", "100"), { ...number("c", "10"), min: "1" }],
      number: {
        rules: [
          {
            when: [
              { left: "b", op: "=", right: "c" },
              { left: "c", op: "!=", right: "3" },
            ],
            then: "a + 1",
          },
        ],
        otherwise: "a + c",
      },
    },
    order: {
      ...EXAMPLES[0].draft,
      fields: [number("x", "1000"), number("y", "1000"), number("z", "1000")],
      number: { rules: [between("x", "1"), between("y", "2"), between("z", "3")], otherwise: "0" },
    },
    agreeing: {
      ...EXAMPLES[0].draft,
      fields: [number("a", "10"), number("c", "1000")],
      round: "down",
      number: {
        rules: [{ when: [{ left: "c", op: "<=", right: "1" }], then: "rounddown(a / 3) * 2" }],
        otherwise: "a * 0.125",
      },
    },
  };
  for (const [name, draft] of Object.entries(drafts)) {
    const { plan, problems } = buildPlan(draft);
    assert.ok(plan, JSON.stringify(problems));
    for await (const { label, right, caught, runs } of runEvidence({
      runSuite,
      suite: wasm("guided_suite"),
      solution: wasm("guided_solution"),
      plan,
      cases: countCases(plan).recommended,
      fuel: 1_000_000n,
      runs: 60,
      random: bytes,
    }))
      // Most answers of "agreeing" are 0, which is what the memorised code says when lost.
      if (name !== "agreeing" || !label.startsWith("Memorised"))
        assert.equal(caught, right ? 0 : runs, `${name}: ${label}`);
  }
  for (const [field, formula] of [
    [number("x", "1000000"), "x / 100000"],
    [list("x", "1000"), "sum(x) / 10"],
  ] as const) {
    const plan = buildPlan({
      ...EXAMPLES[0].draft,
      fields: [field],
      round: "nearest",
      number: { rules: [], otherwise: formula },
    }).plan!;
    const divisor = BigInt(formula.split("/ ")[1]);
    assert.ok(
      plan.cases.some(([{ spec }]) => {
        if (spec.min !== spec.max) return false;
        const sum = spec.min * BigInt(spec.items?.min ?? 1);
        return sum % divisor === divisor / 2n && spec.items?.min === spec.items?.max;
      }),
      formula,
    );
  }
});

test("words that mislead are refused", () => {
  const { draft } = EXAMPLES[1];
  const off = structuredClone(draft);
  off.number.otherwise = "unit price - 10%";
  assert.match(buildPlan(off).problems[0].text, /multiply/);
  off.number.otherwise = "unit price - quantity%";
  assert.match(buildPlan(off).problems[0].text, /multiply/);
  assert.equal(buildPlan({ ...draft, about: "a\u202eb" }).problems[0].where, "about");
  assert.deepEqual(buildPlan({ ...draft, about: "First line\nsecond line" }).problems, []);
});
