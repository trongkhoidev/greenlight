/** Turns the form into a plan, and accepts or refuses a plan without running anything. */
import {
  ceil,
  combine,
  compare,
  explore,
  floor,
  larger,
  MOST_CASES,
  planCases,
  whole,
} from "./cases";
import type { Frac } from "./cases";
import { encodePlan } from "./codec";
import { divides, parseFormula, printFormula, RESERVED_WORDS } from "./formula";
import type { Draft, Expr, Field, Plan, Problem } from "./types";

export const LIMITS = {
  fields: 6,
  rules: 6,
  conditions: 2,
  keep: 2,
  items: 100,
  value: 1_000_000_000_000n,
  randomCases: 8,
  about: 400,
  name: 30,
};

const NODES = 200;
/** Each one reads a whole list again for every item, and the runner limits that work. */
const TOTALS_PER_ITEM = 20;
const EXACT = 1n << 60n;
const ANSWER = 1n << 53n;
const TOO_LARGE = "These numbers get too large to be exact. Lower the largest values.";
const TOO_LONG = "The rules are too long. Shorten them.";
const OPS = ["<", "<=", ">", ">=", "=", "!="];
const ROUNDS = ["down", "up", "nearest"];

class Refused extends Error {}

function guard(...magnitudes: bigint[]) {
  if (magnitudes.some((m) => m > EXACT)) throw new Refused(TOO_LARGE);
}
const size = (v: bigint) => (v < 0n ? -v : v);

/** The values a formula can take, and the largest parts an evaluator can meet on the way. */
interface Range {
  lo: Frac;
  hi: Frac;
  n: bigint;
  d: bigint;
}
function integers(lo: bigint, hi: bigint, n = larger(size(lo), size(hi))): Range {
  guard(n);
  return { lo: whole(lo), hi: whole(hi), n, d: 1n };
}

function analyze(e: Expr, plan: Plan, from?: number): Range {
  switch (e.kind) {
    case "const":
      return integers(e.value, e.value);
    case "item": {
      const { min, max } = plan.fields[from!];
      return integers(min, max);
    }
    case "floor":
    case "ceil": {
      const a = analyze(e.of, plan, from);
      guard(a.n + a.d);
      const to = e.kind === "floor" ? floor : ceil;
      return { lo: whole(to(a.lo)), hi: whole(to(a.hi)), n: a.n, d: 1n };
    }
    case "field":
    case "sum":
    case "count":
    case "smallest":
    case "largest": {
      const { name, min, max, items } = plan.fields[e.field];
      if (e.kind === "field") return integers(min, max);
      const fewest = BigInt(items!.min);
      const most = BigInt(items!.max);
      if (e.kind === "count") return integers(fewest, most);
      if (e.kind === "sum")
        return integers(
          (min < 0n ? most : fewest) * min,
          (max < 0n ? fewest : most) * max,
          most * larger(size(min), size(max)),
        );
      if (fewest < 1n)
        throw new Refused(
          `${e.kind}(${name}) needs a list with at least one item. Raise the fewest items of ${name} to 1.`,
        );
      return integers(min, max);
    }
  }
  const a = analyze(e.left, plan, from);
  const b = analyze(e.right, plan, from);
  let n: bigint;
  let d: bigint;
  if (e.kind === "min" || e.kind === "max") {
    guard(a.n * b.d, b.n * a.d);
    [n, d] = [larger(a.n, b.n), larger(a.d, b.d)];
  } else if (e.kind === "/") {
    if (b.lo.n <= 0n && b.hi.n >= 0n) {
      const names = plan.fields.map((f) => f.name);
      throw new Refused(
        `${printFormula(e.right, names)} can be zero, and nothing can be divided by zero.`,
      );
    }
    [n, d] = [a.n * b.d, a.d * b.n];
  } else if (e.kind === "*") [n, d] = [a.n * b.n, a.d * b.d];
  else [n, d] = [a.n * b.d + b.n * a.d, a.d * b.d];
  guard(n, d);
  const corners = [a.lo, a.hi].flatMap((x) => [b.lo, b.hi].map((y) => combine(e.kind, x, y)));
  const lo = corners.reduce((x, y) => (compare(y, x) < 0n ? y : x));
  const hi = corners.reduce((x, y) => (compare(y, x) > 0n ? y : x));
  return { lo, hi, n, d };
}

/** A formula whose value becomes an answer. */
function answered(e: Expr, round: string, plan: Plan, from?: number) {
  const r = analyze(e, plan, from);
  if (round === "nearest") guard(2n * r.n + r.d, 2n * r.d);
  else guard(r.n + r.d);
  if (size(floor(r.lo)) > ANSWER || size(ceil(r.hi)) > ANSWER) throw new Refused(TOO_LARGE);
}

function nameProblem(name: string, earlier: string[]) {
  if (!name) return "Give this a name.";
  if (name.length > LIMITS.name) return `Use at most ${LIMITS.name} characters.`;
  if (!/^[A-Za-z][A-Za-z0-9]*( [A-Za-z0-9]+)*$/.test(name))
    return "Start with a letter, then use letters, digits and single spaces.";
  const lower = name.toLowerCase();
  if (RESERVED_WORDS.some((word) => word.toLowerCase() === lower))
    return `"${name}" already means something in a formula. Pick another name.`;
  if (earlier.some((other) => other.toLowerCase() === lower))
    return `"${name}" is used twice. Each name has to be different.`;
}

/**
 * Every check that needs no running. `unread` lists fields whose numbers could not
 * be read, and `complete` says that every formula was.
 */
function inspect(plan: Plan, unread = new Set<number>(), complete = true): Problem[] {
  const problems: Problem[] = [];
  const add = (where: string, text: string) => problems.push({ where, text });
  const { fields, answer } = plan;

  if (fields.length < 1) add("fields", "Add at least one input.");
  if (fields.length > LIMITS.fields) add("fields", `Use at most ${LIMITS.fields} inputs.`);
  if (plan.cases.length > MOST_CASES) add("cases", "There are too many special cases.");
  if (problems.length) return problems;
  if ([...plan.about].length > LIMITS.about)
    add("about", `Use at most ${LIMITS.about} characters.`);

  if (/[^\P{Cc}\n\t]|\p{Bidi_Control}/u.test(plan.about))
    add("about", "The description contains hidden characters. Type it again without them.");

  const names = fields.map((f) => f.name);
  names.forEach((name, i) => {
    const text = nameProblem(name, names.slice(0, i));
    if (text) add(`fields.${i}.name`, text);
  });
  const answerProblem = nameProblem(plan.answerName, names);
  if (answerProblem) add("answerName", answerProblem);

  let ranges = unread.size === 0;
  fields.forEach(({ min, max, items }, i) => {
    if (unread.has(i)) return;
    const wrong = (part: string, text: string) => {
      add(`fields.${i}.${part}`, text);
      ranges = false;
    };
    const limit = LIMITS.value.toLocaleString("en-US");
    for (const [part, v] of [
      ["min", min],
      ["max", max],
    ] as const)
      if (size(v) > LIMITS.value) wrong(part, `Use a number between -${limit} and ${limit}.`);
    if (min > max) wrong("max", "The largest value is below the smallest value.");
    if (!items) return;
    for (const [part, n] of [
      ["minItems", items.min],
      ["maxItems", items.max],
    ] as const)
      if (!Number.isInteger(n) || n < 0 || n > LIMITS.items)
        wrong(part, `A list can have 0 to ${LIMITS.items} items.`);
    if (items.min > items.max) wrong("maxItems", "The most items is below the fewest items.");
    if (items.max < 1) wrong("maxItems", "A list needs room for at least 1 item.");
  });

  const used = new Set<number>();
  let nodes = 0;
  let totals = 0;
  /** Checks the shape without recursion, so that a hostile formula cannot overflow. */
  function readable(root: Expr, where: string, item: boolean) {
    const stack = [root];
    while (stack.length) {
      const e = stack.pop()!;
      if (++nodes > NODES) {
        add(where, TOO_LONG);
        return false;
      }
      let ok = false;
      if (e.kind === "const") ok = typeof e.value === "bigint";
      else if (e.kind === "item") ok = item;
      else if ("field" in e) {
        const field = fields[e.field];
        ok = !!field && !!field.items === (e.kind !== "field");
        used.add(e.field);
        if (e.kind !== "field" && answer.kind === "list" && ++totals > TOTALS_PER_ITEM) {
          add(where, TOO_LONG);
          return false;
        }
      } else if (e.kind === "floor" || e.kind === "ceil") {
        stack.push(e.of);
        ok = true;
      } else if ("left" in e && ["+", "-", "*", "/", "min", "max"].includes(e.kind)) {
        stack.push(e.left, e.right);
        ok = true;
      }
      if (!ok) {
        add(where, "This formula cannot be read.");
        return false;
      }
    }
    return true;
  }
  /** Runs one magnitude check if the formulas can be read and the ranges make sense. */
  function exact(where: string, formulas: Expr[], check: () => void, item = false) {
    if (!formulas.every((e) => readable(e, where, item)) || !ranges) return;
    try {
      check();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      add(where, e.message);
    }
  }
  const op = (value: string, where: string) => {
    if (!OPS.includes(value)) add(where, "Choose how to compare.");
  };
  const rounding = (value: string) => {
    if (!ROUNDS.includes(value)) add("round", "Choose how to round.");
  };
  const input = (i: number, list: boolean, where: string) => {
    const field: Field | undefined = fields[i];
    if (field && !!field.items === list) {
      used.add(i);
      return field;
    }
    add(where, list ? "Choose a list input." : "Choose a number input.");
  };

  let result = "number.otherwise";
  if (answer.kind === "number") {
    rounding(answer.round);
    if (answer.rules.length > LIMITS.rules) {
      add("number.rules", `Use at most ${LIMITS.rules} rules.`);
      return problems;
    }
    answer.rules.forEach((rule, k) => {
      const at = `number.rules.${k}`;
      if (rule.when.length < 1 || rule.when.length > LIMITS.conditions) {
        add(at, `A rule needs 1 to ${LIMITS.conditions} conditions.`);
        return;
      }
      rule.when.forEach((c, j) => {
        op(c.op, `${at}.when.${j}.op`);
        exact(`${at}.when.${j}.left`, [c.left, c.right], () => {
          const a = analyze(c.left, plan);
          const b = analyze(c.right, plan);
          guard(a.n * b.d, b.n * a.d);
        });
      });
      exact(`${at}.then`, [rule.then], () => answered(rule.then, answer.round, plan));
    });
    exact(result, [answer.otherwise], () => answered(answer.otherwise, answer.round, plan));
  } else if (answer.kind === "list") {
    result = "list.from";
    const from = input(answer.from, true, result);
    if (answer.keep.length > LIMITS.keep) {
      add("list.keep", `Use at most ${LIMITS.keep} filters.`);
      return problems;
    }
    if (!from) return problems;
    answer.keep.forEach((keep, k) => {
      op(keep.op, `list.keep.${k}.op`);
      exact(`list.keep.${k}.than`, [keep.than], () => {
        const than = analyze(keep.than, plan);
        guard(larger(size(from.min), size(from.max)) * than.d, than.n);
      });
    });
    const change = answer.change;
    if (change) {
      rounding(change.round);
      exact(
        "list.change",
        [change.to],
        () => answered(change.to, change.round, plan, answer.from),
        true,
      );
    }
    if (!["given", "up", "down"].includes(answer.order)) add("list.order", "Choose an order.");
    const first = answer.first;
    if (first) exact("list.first", [first], () => analyze(first, plan));
  } else if (answer.kind === "split") {
    result = "split.total";
    const total = input(answer.total, false, "split.total");
    const weights = input(answer.weights, true, "split.weights");
    if (total && weights && ranges) {
      if (total.min < 0n)
        add("split.total", "The total cannot be below 0. Raise its smallest value to 0 or more.");
      if (weights.min < 1n)
        add("split.weights", "Each weight has to be at least 1. Raise the smallest value.");
      if (weights.items!.min < 1)
        add("split.weights", "There has to be at least 1 weight. Raise the fewest items to 1.");
      if (total.max * BigInt(weights.items!.max) * weights.max > EXACT)
        add("split.total", TOO_LARGE);
    }
  } else add("answer", "Choose a kind of answer.");

  if (complete && unread.size === 0) {
    const varies = ({ min, max, items }: Field) =>
      items ? items.max > items.min || (max > min && items.max > 0) : max > min;
    if (ranges && fields.length && !fields.some(varies))
      add("fields.0.max", "No input can change. Let at least one take more than one value.");
    if (!used.size) add(result, "The answer does not depend on any input.");
    fields.forEach(({ name }, i) => {
      if (!used.has(i))
        add(`fields.${i}.name`, `${name} is not used. Use it in a rule or remove it.`);
    });
  }

  if (ranges)
    plan.cases.forEach((one, i) => {
      let last = -1;
      const fits =
        one.length <= fields.length &&
        one.every(({ field, spec }) => {
          const full = fields[field];
          const rising = field > last;
          last = field;
          if (!rising || !full || !!full.items !== !!spec.items) return false;
          if (spec.min < full.min || spec.max > full.max || spec.min > spec.max) return false;
          if (!spec.items) return true;
          const { min, max } = spec.items;
          return (
            Number.isInteger(min) &&
            Number.isInteger(max) &&
            min >= full.items!.min &&
            max <= full.items!.max &&
            min <= max
          );
        });
      if (!fits) add(`cases.${i}`, "This special case does not fit the inputs.");
    });
  return problems;
}

/** Accepts or refuses a plan, including one read from the chain. Never throws. */
export function reviewPlan(plan: Plan): Problem[] {
  try {
    const problems = inspect(plan);
    const { answer } = plan;
    if (problems.length || answer.kind !== "number" || !answer.rules.length) return problems;
    const { reached } = explore(plan);
    answer.rules.forEach((_, k) => {
      if (!reached.has(k))
        problems.push({
          where: `number.rules.${k}`,
          text: "The search found no input for this rule. An earlier rule may always apply first, or its conditions may never be true together. Remove it or write it in a simpler way.",
        });
    });
    if (!reached.has(answer.rules.length))
      problems.push({
        where: "number.otherwise",
        text: "The rules before this one already cover every input. Remove one of them or change it.",
      });
    return problems;
  } catch {
    return [{ where: "about", text: "This plan cannot be read." }];
  }
}

export function countCases(plan: Plan): { special: number; recommended: number } {
  const special = plan.cases.length;
  return { special, recommended: Math.min(256, Math.max(16, special + LIMITS.randomCases)) };
}

export function buildPlan(draft: Draft): { plan?: Plan; problems: Problem[] } {
  const problems: Problem[] = [];
  const add = (where: string, text: string) => problems.push({ where, text });
  const unread = new Set<number>();
  let complete = true;

  const number = (text: string, where: string, field: number) => {
    const clean = text.trim();
    if (clean.length <= 30 && /^-?(\d+|\d{1,3}(,\d{3})+)$/.test(clean))
      return BigInt(clean.replaceAll(",", ""));
    add(where, "Write a whole number, for example 5,000.");
    unread.add(field);
    return 0n;
  };
  const fields = draft.fields.map((f, i): Field => {
    const at = `fields.${i}`;
    return {
      name: f.name.trim(),
      min: number(f.min, `${at}.min`, i),
      max: number(f.max, `${at}.max`, i),
      ...(f.kind === "list" && {
        items: {
          min: Number(number(f.minItems, `${at}.minItems`, i)),
          max: Number(number(f.maxItems, `${at}.maxItems`, i)),
        },
      }),
    };
  });
  const known = draft.fields.map((f) => ({ name: f.name.trim(), kind: f.kind }));

  const formula = (text: string, where: string, item = false): Expr => {
    try {
      if (!text.trim()) throw new Error("Write a number or a formula here.");
      return parseFormula(text, known, item);
    } catch (e) {
      add(where, (e as Error).message);
      complete = false;
      return { kind: "const", value: 0n };
    }
  };
  const optional = (text: string, where: string, item = false) =>
    text.trim() ? formula(text, where, item) : undefined;
  const choose = (name: string, kind: "number" | "list", where: string) => {
    const wanted = name.trim().toLowerCase();
    const i = known.findIndex((f) => f.kind === kind && f.name.toLowerCase() === wanted);
    if (i < 0) {
      add(where, kind === "list" ? "Choose a list input." : "Choose a number input.");
      complete = false;
    }
    return i;
  };

  const round = draft.round || "down";
  let rounded: Expr[] = [];
  let answer: Plan["answer"];
  if (draft.answer === "number") {
    const rules = draft.number.rules.map((rule, k) => {
      const at = `number.rules.${k}`;
      return {
        when: rule.when.map((c, j) => ({
          op: c.op,
          left: formula(c.left, `${at}.when.${j}.left`),
          right: formula(c.right, `${at}.when.${j}.right`),
        })),
        then: formula(rule.then, `${at}.then`),
      };
    });
    const otherwise = formula(draft.number.otherwise, "number.otherwise");
    rounded = [...rules.map((rule) => rule.then), otherwise];
    answer = { kind: "number", rules, otherwise, round };
  } else if (draft.answer === "list") {
    const list = draft.list;
    const from = choose(list.from, "list", "list.from");
    const keep = list.keep.map((k, i) => ({
      op: k.op,
      than: formula(k.than, `list.keep.${i}.than`),
    }));
    const to = optional(list.change, "list.change", true);
    const first = optional(list.first, "list.first");
    if (to) rounded = [to];
    answer = {
      kind: "list",
      from,
      keep,
      ...(to && { change: { to, round } }),
      unique: list.unique,
      order: list.order,
      ...(first && { first }),
    };
  } else {
    const total = choose(draft.split.total, "number", "split.total");
    const weights = choose(draft.split.weights, "list", "split.weights");
    answer = { kind: "split", total, weights };
  }
  if (!draft.round && rounded.some(divides))
    add("round", "Choose how to round when the result is not a whole number.");

  const plan: Plan = {
    about: draft.about.trim(),
    fields,
    answerName: draft.answerName.trim(),
    answer,
    cases: [],
  };
  const already = new Set(problems.map((p) => p.where));
  problems.push(...inspect(plan, unread, complete).filter((p) => !already.has(p.where)));
  if (problems.length) return { problems };

  plan.cases = planCases(plan);
  problems.push(...reviewPlan(plan));
  if (!problems.length)
    try {
      encodePlan(plan);
    } catch (e) {
      add("about", (e as Error).message);
    }
  return problems.length ? { problems } : { plan, problems };
}
