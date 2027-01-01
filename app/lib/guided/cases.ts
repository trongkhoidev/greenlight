/** Exact evaluation of a plan and the special cases that cover its rules. */
import { divides } from "./formula";
import type { Case, Condition, Expr, Op, Plan, Round, Rule, Spec, Value } from "./types";

export const MOST_CASES = 32;

/** An exact fraction with a positive denominator. */
export interface Frac {
  n: bigint;
  d: bigint;
}
export const whole = (n: bigint): Frac => ({ n, d: 1n });
export const floor = ({ n, d }: Frac) => n / d - (n % d < 0n ? 1n : 0n);
export const ceil = ({ n, d }: Frac) => -floor({ n: -n, d });
export const roundTo = (a: Frac, how: Round) =>
  how === "down" ? floor(a) : how === "up" ? ceil(a) : floor({ n: 2n * a.n + a.d, d: 2n * a.d });
export const compare = (a: Frac, b: Frac) => a.n * b.d - b.n * a.d;
export const smaller = (a: bigint, b: bigint) => (a < b ? a : b);
export const larger = (a: bigint, b: bigint) => (a > b ? a : b);

interface Aggregate {
  sum: bigint;
  count: bigint;
  smallest: bigint;
  largest: bigint;
}
export function combine(kind: "+" | "-" | "*" | "/" | "min" | "max", a: Frac, b: Frac): Frac {
  switch (kind) {
    case "+":
      return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
    case "-":
      return { n: a.n * b.d - b.n * a.d, d: a.d * b.d };
    case "*":
      return { n: a.n * b.n, d: a.d * b.d };
    case "/":
      return b.n < 0n ? { n: -a.n * b.d, d: -a.d * b.n } : { n: a.n * b.d, d: a.d * b.n };
    case "min":
      return compare(a, b) <= 0n ? a : b;
    case "max":
      return compare(a, b) >= 0n ? a : b;
  }
}

/** What formulas can see of the inputs: numbers, and the totals of each list. */
type Point = (bigint | Aggregate)[];

function aggregate(items: bigint[]): Aggregate {
  let sum = 0n;
  let smallest = items[0] ?? 0n;
  let largest = smallest;
  for (const item of items) {
    sum += item;
    smallest = smaller(smallest, item);
    largest = larger(largest, item);
  }
  return { sum, count: BigInt(items.length), smallest, largest };
}
const uniform = (n: bigint, v: bigint): Aggregate => ({
  sum: n * v,
  count: n,
  smallest: v,
  largest: v,
});

function value(e: Expr, point: Point, item = 0n): Frac {
  switch (e.kind) {
    case "const":
      return whole(e.value);
    case "item":
      return whole(item);
    case "field":
      return whole(point[e.field] as bigint);
    case "sum":
    case "count":
    case "smallest":
    case "largest":
      return whole((point[e.field] as Aggregate)[e.kind]);
    case "floor":
      return whole(floor(value(e.of, point, item)));
    case "ceil":
      return whole(ceil(value(e.of, point, item)));
  }
  return combine(e.kind, value(e.left, point, item), value(e.right, point, item));
}

function test(op: Op, difference: bigint) {
  if (op === "<") return difference < 0n;
  if (op === "<=") return difference <= 0n;
  if (op === ">") return difference > 0n;
  if (op === ">=") return difference >= 0n;
  return (difference === 0n) === (op === "=");
}
const difference = (c: Condition, point: Point) =>
  compare(value(c.left, point), value(c.right, point));
const holds = (c: Condition, point: Point) => test(c.op, difference(c, point));
/** The first rule whose conditions all hold, or `rules.length` for "otherwise". */
function decide(rules: Rule[], point: Point): number {
  const found = rules.findIndex((rule) => rule.when.every((c) => holds(c, point)));
  return found < 0 ? rules.length : found;
}

export function evaluate(plan: Plan, inputs: Value[]): { answer: Value; rule?: number } {
  const point = inputs.map((v) => (Array.isArray(v) ? aggregate(v) : v));
  const a = plan.answer;
  if (a.kind === "number") {
    const rule = decide(a.rules, point);
    const then = a.rules[rule]?.then ?? a.otherwise;
    return { answer: roundTo(value(then, point), a.round), rule };
  }
  if (a.kind === "split") {
    const total = inputs[a.total] as bigint;
    const weights = inputs[a.weights] as bigint[];
    const sum = aggregate(weights).sum;
    let prefix = 0n;
    let paid = 0n;
    const shares = weights.map((weight) => {
      prefix += weight;
      const upTo = (total * prefix) / sum;
      const share = upTo - paid;
      paid = upTo;
      return share;
    });
    return { answer: shares };
  }
  let items = (inputs[a.from] as bigint[]).filter((item) =>
    a.keep.every((k) => test(k.op, compare(whole(item), value(k.than, point, item)))),
  );
  const change = a.change;
  if (change) items = items.map((item) => roundTo(value(change.to, point, item), change.round));
  if (a.unique) items = [...new Set(items)];
  if (a.order !== "given") {
    const way = a.order === "up" ? 1 : -1;
    items = [...items].sort((x, y) => (x < y ? -way : x > y ? way : 0));
  }
  if (a.first) {
    const n = floor(value(a.first, point));
    items = items.slice(0, Number(larger(0n, smaller(n, BigInt(items.length)))));
  }
  return { answer: items };
}

/** The fields some formulas read, in the order they appear. */
export function fieldsOf(exprs: Expr[], into = new Set<number>()): Set<number> {
  for (const e of exprs) {
    if ("field" in e) into.add(e.field);
    else if ("left" in e) fieldsOf([e.left, e.right], into);
    else if ("of" in e) fieldsOf([e.of], into);
  }
  return into;
}
const sides = (conditions: Condition[]) => conditions.flatMap((c) => [c.left, c.right]);

/** SplitMix64 with a fixed seed, so that a plan always gets the same cases. */
function generator() {
  let state = 1n;
  const mask = (1n << 64n) - 1n;
  return (low: bigint, high: bigint) => {
    state = (state + 0x9e3779b97f4a7c15n) & mask;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & mask;
    return low + ((z ^ (z >> 31n)) % (high - low + 1n));
  };
}

const NOT = { "<": ">=", "<=": ">", ">": "<=", ">=": "<", "=": "!=", "!=": "=" } as const;
const MIRROR = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=", "!=": "!=" } as const;

/** A condition that compares one number field, list length or item with a constant. */
function simple(c: Condition, items = false) {
  for (const [side, other, op] of [
    [c.left, c.right, c.op],
    [c.right, c.left, MIRROR[c.op]],
  ] as const)
    if (
      (side.kind === "field" || side.kind === "count" || (items && side.kind === "smallest")) &&
      other.kind === "const"
    )
      return { field: side.field, count: side.kind === "count", op, value: other.value };
}

/** Narrows the box to where the condition holds, unless nothing would be left. */
function narrow(box: Spec[], c: Condition, negate: boolean, items = false) {
  const s = simple(c, items);
  if (!s) return;
  const op = negate ? NOT[s.op] : s.op;
  const spec = box[s.field];
  let low = s.count ? BigInt(spec.items!.min) : spec.min;
  let high = s.count ? BigInt(spec.items!.max) : spec.max;
  const v = s.value;
  if (op === "<") high = smaller(high, v - 1n);
  if (op === "<=") high = smaller(high, v);
  if (op === ">") low = larger(low, v + 1n);
  if (op === ">=") low = larger(low, v);
  if (op === "=") [low, high] = [larger(low, v), smaller(high, v)];
  if (op === "!=" && low === v) low += 1n;
  if (op === "!=" && high === v) high -= 1n;
  if (low > high) return;
  box[s.field] = s.count
    ? { ...spec, items: { min: Number(low), max: Number(high) } }
    : { ...spec, min: low, max: high };
}

const key = (c: unknown) => JSON.stringify(c, (_, v) => (typeof v === "bigint" ? `${v}` : v));

/** The cases, and which rules they or the search reached. */
export function explore(plan: Plan): { cases: Case[]; reached: Set<number> } {
  const rng = generator();
  const full: Spec[] = plan.fields.map(({ min, max, items }) => ({
    min,
    max,
    ...(items && { items }),
  }));
  const answer = plan.answer;
  const rules = answer.kind === "number" ? answer.rules : [];
  const reached = new Set<number>();

  // Constants next to a field are worth trying as its values.
  const marks = plan.fields.map(() => [] as bigint[]);
  for (const c of rules.flatMap((rule) => rule.when)) {
    const s = simple(c);
    if (s) marks[s.field].push(s.value - 1n, s.value, s.value + 1n);
  }

  const shared = marks.flat();
  function pick(low: bigint, high: bigint, near: bigint[] = []): bigint {
    const way = rng(0n, 8n);
    if (way === 0n) return low;
    if (way === 1n) return high;
    if (way === 2n) return (low + high) / 2n;
    if (way === 3n || way === 4n) {
      // Inputs are often compared with each other, so a limit of one is tried on all.
      const inside = (way === 3n ? near : shared).filter((m) => m >= low && m <= high);
      if (inside.length) return inside[Number(rng(0n, BigInt(inside.length - 1)))];
    }
    return rng(low, high);
  }

  /** A random point in the box. `even` lists hold one repeated value, so a case can say them. */
  function sample(box: Spec[], even = false): Point {
    return box.map((spec, f) => {
      if (!spec.items) return pick(spec.min, spec.max, marks[f]);
      const n = pick(BigInt(spec.items.min), BigInt(spec.items.max), marks[f]);
      if (even || rng(0n, 3n) === 0n) return uniform(n, pick(spec.min, spec.max));
      return aggregate(Array.from({ length: Number(n) }, () => rng(spec.min, spec.max)));
    });
  }

  function boxFor(k: number, own: boolean, skip?: Condition): Spec[] {
    const box = [...full];
    for (const rule of rules.slice(0, k))
      if (rule.when.length === 1) narrow(box, rule.when[0], true);
    if (own) for (const c of rules[k]?.when ?? []) if (c !== skip) narrow(box, c, false);
    return box;
  }

  /** Whether taking rule k or the next one that fits changes the answer at this point. */
  const matters = (k: number, point: Point) => {
    if (answer.kind !== "number") return false;
    const later = k + 1 + decide(rules.slice(k + 1), point);
    const result = (r: number) =>
      roundTo(value(rules[r]?.then ?? answer.otherwise, point), answer.round);
    return result(k) !== result(later);
  };

  /** Whether everything in rule k holds here, apart from this condition. */
  const alone = (k: number, condition: Condition, point: Point) =>
    rules[k].when.every((c) => c === condition || holds(c, point));

  /** Two neighbouring points where one condition of rule k flips and changes the decision. */
  function flip(k: number, condition: Condition): [Point, Point] | undefined {
    const around = boxFor(k, true, condition);
    const equality = condition.op === "=" || condition.op === "!=";
    const fields = [...fieldsOf([condition.left, condition.right])];
    let near: [Point, Point] | undefined;
    let exact: [Point, Point] | undefined;
    // shortcut: lists are tried as one repeated value, so a sum limit may be missed by a few.
    for (let tries = 0; tries < 150; tries++) {
      for (const f of fields) {
        const base = sample(around, true);
        const { min, max, items } = full[f];
        const knobs: [bigint, bigint, (x: bigint) => bigint | Aggregate][] = [];
        if (!items) knobs.push([min, max, (x) => x]);
        else {
          const at = base[f] as Aggregate;
          const one = larger(1n, BigInt(items.min));
          const n = tries === 0 ? one : larger(one, at.count);
          if (n <= BigInt(items.max)) knobs.push([min, max, (x) => uniform(n, x)]);
          knobs.push([BigInt(items.min), BigInt(items.max), (x) => uniform(x, at.smallest)]);
        }
        for (const [first, last, make] of knobs) {
          const at = (x: bigint) => base.map((v, i) => (i === f ? make(x) : v));
          const seen = (x: bigint) => {
            const d = difference(condition, at(x));
            return equality ? (d > 0n ? 1 : d < 0n ? -1 : 0) : test(condition.op, d);
          };
          let low = first;
          let high = last;
          const start = seen(low);
          if (seen(high) === start) high = rng(low, high);
          if (seen(high) === start) continue;
          while (high - low > 1n) {
            const middle = low + (high - low) / 2n;
            if (seen(middle) === start) low = middle;
            else high = middle;
          }
          for (const [a, b] of [
            [low, high],
            [high, high + 1n],
          ]) {
            if (b > last || holds(condition, at(a)) === holds(condition, at(b))) continue;
            const [yes, no] = holds(condition, at(a)) ? [at(a), at(b)] : [at(b), at(a)];
            if (decide(rules, yes) !== k || decide(rules, no) <= k) continue;
            near ??= [yes, no];
            if (!alone(k, condition, no)) continue;
            // A flip that lands exactly on the limit is what tells "<" from "<=".
            const tie = [yes, no].find((point) => !difference(condition, point));
            if (tie && matters(k, tie)) return [yes, no];
            if (tie) exact ??= [yes, no];
          }
        }
      }
    }
    return exact ?? near;
  }

  /**
   * Narrows `first` until every sample of it satisfies `ok`, pinning fields of the
   * rules up to k to their values at `point` only as far as needed.
   */
  function settle(
    k: number,
    point: Point,
    first: Spec[],
    pinned: Set<number>,
    ok: (d: number) => boolean,
  ): Spec[] | undefined {
    const counted = new Set<number>();
    const read = new Set<number>();
    const visit = (e: Expr) => {
      if (e.kind === "count") counted.add(e.field);
      else if ("field" in e) read.add(e.field);
      else if ("left" in e) [e.left, e.right].forEach(visit);
      else if ("of" in e) visit(e.of);
    };
    sides(rules.slice(0, k + 1).flatMap((rule) => rule.when)).forEach(visit);
    const pin = (box: Spec[], f: number) => {
      const at = point[f];
      const spec = full[f];
      if (typeof at === "bigint") box[f] = { min: at, max: at };
      else {
        const n = Number(at.count);
        const any = n === 0 || (counted.has(f) && !read.has(f));
        box[f] = {
          min: any ? spec.min : at.smallest,
          max: any ? spec.max : at.largest,
          items: { min: n, max: n },
        };
      }
    };
    const stable = (box: Spec[]) => {
      for (let i = 0; i < 96; i++) if (!ok(decide(rules, sample(box)))) return false;
      return true;
    };
    let box = [...first];
    pinned.forEach((f) => pin(box, f));
    if (stable(box)) return box;
    box = boxFor(k, false);
    pinned.forEach((f) => pin(box, f));
    if (stable(box)) return box;
    for (const f of [...counted, ...read]) {
      pin(box, f);
      if (stable(box)) return box;
    }
  }

  const cases: Case[] = [];
  const seen = new Set<string>();
  function add(box: Spec[] | undefined) {
    if (!box) return;
    const narrowed = box.flatMap((spec, field) =>
      key(spec) === key(full[field]) ? [] : [{ field, spec }],
    );
    if (!narrowed.length || seen.has(key(narrowed))) return;
    seen.add(key(narrowed));
    cases.push(narrowed);
  }
  const edge = (pickMax: boolean): Spec[] =>
    full.map(({ min, max, items }) => {
      const v = pickMax ? max : min;
      const n = pickMax ? items?.max : items?.min;
      return { min: v, max: v, ...(items && { items: { min: n!, max: n! } }) };
    });
  /** One list at a chosen length, and optionally in a chosen range of values. */
  const list = (box: Spec[], f: number, low: number, high: number, values?: [bigint, bigint]) => {
    const { min, max, items } = full[f];
    if (low > high || low < items!.min || high > items!.max) return;
    const [a, b] = values ?? [min, max];
    const out = [...box];
    out[f] = { min: a, max: b, items: { min: low, max: high } };
    return out;
  };
  const several = (f: number, want = 6): [number, number] => {
    const { min, max } = full[f].items!;
    return [Math.min(max, Math.max(min, want)), max];
  };
  /** What a case must fix so that these fields have their values at `point`. */
  const fix = (point: Point, fields: Iterable<number>): Spec[] => {
    const box = [...full];
    for (const f of fields) {
      const v = point[f];
      box[f] =
        typeof v === "bigint"
          ? { min: v, max: v }
          : {
              min: v.smallest,
              max: v.largest,
              items: { min: Number(v.count), max: Number(v.count) },
            };
    }
    return box;
  };
  /** Calls `visit` with points where another way to round gives another answer. */
  const roundings = (now: Round, draw: () => Frac | undefined, visit: () => void) => {
    const ways: ((a: Frac) => bigint)[] = (["down", "up", "nearest"] as const)
      .filter((other) => other !== now)
      .map((other) => (a) => roundTo(a, other));
    const open = new Set(ways);
    for (let i = 0; open.size && i < 3000; i++) {
      const exact = draw();
      if (!exact) continue;
      const wrong = [...open].filter((way) => way(exact) !== roundTo(exact, now));
      // One point should tell several ways apart, if the formula has such a point.
      if (!wrong.length || (i < 300 && wrong.length < Math.min(2, open.size))) continue;
      wrong.forEach((way) => open.delete(way));
      visit();
    }
  };
  /** A value where the result is exactly half way, for formulas that grow evenly in x. */
  const half = (at: (x: bigint) => Frac, low: bigint, high: bigint) => {
    if (low >= high) return;
    const a = at(low);
    const b = at(low + 1n);
    if (a.d !== b.d) return;
    // Solves 2 * (a.n + t * (b.n - a.n)) = a.d modulo 2 * a.d with the extended Euclid algorithm.
    const m = 2n * a.d;
    const mod = (v: bigint, by: bigint) => ((v % by) + by) % by;
    let [r, next, s, t] = [m, mod(2n * (b.n - a.n), m), 0n, 1n];
    while (next) {
      const q = r / next;
      [r, next, s, t] = [next, r - q * next, t, s - q * t];
    }
    const wanted = mod(a.d - 2n * a.n, m);
    if (wanted % r) return;
    const every = m / r;
    const first = low + mod((wanted / r) * s, every);
    if (first > high) return;
    const x = first + every * rng(0n, (high - first) / every);
    const exact = at(x);
    return (2n * exact.n - exact.d) % (2n * exact.d) ? undefined : x;
  };
  const neighbours = (f: number): [bigint, bigint] => {
    const { min, max } = full[f];
    const low = rng(min, larger(min, max - 2n));
    return [low, smaller(low + 2n, max)];
  };

  if (answer.kind === "number") {
    const witness: Point[] = [];
    const everything = [
      ...rules.flatMap((rule) => [...sides(rule.when), rule.then]),
      answer.otherwise,
    ];
    rules.forEach((rule, k) => {
      const fields = fieldsOf(sides(rule.when));
      for (const condition of rule.when) {
        const found = flip(k, condition);
        if (!found || !alone(k, condition, found[1])) {
          // Both sides may need other inputs, as in "b is c and c is not 3". Then only the
          // side that this one condition refuses is tried.
          const box = boxFor(k, true, condition);
          for (let i = 0; rule.when.length > 1 && i < 2000; i++) {
            const point = sample(box, true);
            if (holds(condition, point) || decide(rules, point) <= k) continue;
            if (!alone(k, condition, point) || !matters(k, point)) continue;
            add(fix(point, fieldsOf(everything)));
            break;
          }
        }
        if (!found) continue;
        const [yes, no] = found;
        witness[k] ??= yes;
        reached.add(k).add(decide(rules, no));
        for (const [point, ok] of [
          [yes, (d: number) => d === k],
          [no, (d: number) => d > k],
        ] as const) {
          let box = settle(k, point, full, fields, ok);
          // Free inputs must not make the wrong side of the limit give the same answer.
          const open = box && matters(k, point) && !difference(condition, point);
          if (open && Array.from({ length: 60 }, () => sample(box!)).some((p) => !matters(k, p)))
            box = fix(point, fieldsOf(everything));
          add(box);
        }
      }
    });
    for (let k = 0; k <= rules.length; k++) {
      const box = boxFor(k, true);
      for (let i = 0; !witness[k] && i < 300; i++) {
        const point = sample(box, true);
        if (decide(rules, point) === k) witness[k] = point;
      }
      if (!witness[k]) continue;
      reached.add(k);
      add(settle(k, witness[k], box, new Set(), (d) => d === k));
    }
    for (let k = 0; k <= rules.length; k++) {
      const then = rules[k]?.then ?? answer.otherwise;
      if (!witness[k] || !divides(then)) continue;
      const needed = fieldsOf([then, ...sides(rules.slice(0, k + 1).flatMap((r) => r.when))]);
      const box = boxFor(k, true);
      let point: Point;
      const draw = () => {
        point = sample(box, true);
        return decide(rules, point) === k ? value(then, point) : undefined;
      };
      roundings(answer.round, draw, () => add(fix(point, needed)));
      if (answer.round !== "nearest") continue;
      const read = [...fieldsOf([then])];
      for (let i = 0; read.length && i < 20; i++) {
        const f = read[i % read.length];
        const base = sample(box, true);
        const { min, max, items } = box[f];
        const count = BigInt(Math.max(1, items?.min ?? 1));
        const at = (x: bigint) => base.map((v, g) => (g !== f ? v : items ? uniform(count, x) : x));
        const x = half((x) => value(then, at(x)), min, max);
        if (x === undefined || decide(rules, at(x)) !== k) continue;
        add(fix(at(x), needed));
        break;
      }
    }
    // Two rules that both fit, so that checking them in another order shows.
    rules.forEach((rule, k) => {
      for (const other of rules.slice(k + 1)) {
        const box = boxFor(k, true);
        for (const c of other.when) narrow(box, c, false);
        for (let i = 0; i < 100; i++) {
          const point = sample(box, true);
          if (decide(rules, point) !== k || !other.when.every((c) => holds(c, point))) continue;
          const [a, b] = [rule.then, other.then].map((e) => roundTo(value(e, point), answer.round));
          if (a === b) continue;
          add(fix(point, fieldsOf(everything)));
          break;
        }
      }
    });
    // Only a rule that no search reached costs random samples.
    for (let i = 0; i < 3000 && reached.size <= rules.length; i++)
      reached.add(decide(rules, sample(full)));
    const rule = cases.splice(0);
    const lists = (pick: (f: number) => Spec[] | undefined) =>
      full.map((spec, f) => (spec.items && pick(f)?.[f]) || spec);
    add(edge(false));
    add(edge(true));
    add(lists((f) => list(full, f, 1, 1)));
    add(lists((f) => list(full, f, full[f].items!.max, full[f].items!.max)));
    add(lists((f) => list(full, f, ...several(f, 2), neighbours(f))));
    // Smallest, largest, single and repeated inputs are kept when many rules fill the list.
    cases.unshift(...rule.slice(0, MOST_CASES - cases.length));
  } else if (answer.kind === "list") {
    const f = answer.from;
    const { min, max, items } = plan.fields[f];
    add(list(full, f, items!.min, items!.min));
    // One item that the constant filters keep, so that losing it always shows.
    const one = [...full];
    for (const { op, than } of answer.keep)
      if (than.kind === "const")
        narrow(one, { op, left: { kind: "smallest", field: f }, right: than }, false, true);
    add(list(full, f, 1, 1, [one[f].min, one[f].max]));
    add(list(full, f, items!.max, items!.max));
    if (items!.max >= 2) add(list(full, f, ...several(f), neighbours(f)));

    /** Fixes what a formula reads so that its value is known and useful. */
    const pinned = (e: Expr, useful: (v: Frac) => boolean) => {
      const fields = fieldsOf([e]);
      if (fields.has(f)) return;
      for (let i = 0; i < 200; i++) {
        const point = sample(full, true);
        const at = value(e, point);
        if (!useful(at)) continue;
        return { at, box: fix(point, fields) };
      }
    };
    const others = fieldsOf(answer.keep.map((keep) => keep.than));
    others.delete(f);
    // Repeats that the filters let through, whatever the length of the list.
    for (let i = 0; answer.keep.length && items!.max >= 2 && i < 500; i++) {
      const point = sample(full, true);
      const v = pick(min, max);
      const kept = several(f).every((n) => {
        const at = point.map((old, g) => (g === f ? uniform(BigInt(n), v) : old));
        return answer.keep.every((k) => test(k.op, compare(whole(v), value(k.than, at))));
      });
      if (!kept) continue;
      add(list(fix(point, others), f, ...several(f), [v, v]));
      break;
    }
    for (const keep of answer.keep) {
      // Whether an item sits exactly at this limit and the other filters let it through.
      const ties = (item: bigint, point: Point) =>
        answer.keep.every((k) => {
          const d = compare(whole(item), value(k.than, point));
          return k === keep ? d === 0n : test(k.op, d);
        });
      if (fieldsOf([keep.than]).has(f)) {
        // The limit moves with the list, so look for a narrow range that often holds a tie.
        let best = 0;
        let box: Spec[] | undefined;
        for (let i = 0; i < 300 && best < 20; i++) {
          const low = pick(min, max);
          const high = smaller(max, low + rng(0n, 4n));
          const tried = list(fix(sample(full, true), others), f, ...several(f), [low, high])!;
          let hits = 0;
          for (let n = 0; n < 20; n++) {
            const count = rng(BigInt(tried[f].items!.min), BigInt(tried[f].items!.max));
            const items = Array.from({ length: Number(count) }, () => rng(low, high));
            const point = sample(tried).map((v, g) => (g === f ? aggregate(items) : v));
            if (items.some((item) => ties(item, point))) hits++;
          }
          if (hits > best) [best, box] = [hits, tried];
        }
        add(box);
        continue;
      }
      let found: { limit: bigint; box: Spec[] } | undefined;
      for (let i = 0; !found && i < 1000; i++) {
        const point = sample(full, true);
        const limit = floor(value(keep.than, point));
        if (limit >= min && limit <= max && ties(limit, point))
          found = { limit, box: fix(point, others) };
      }
      if (!found) continue;
      const { limit, box } = found;
      // Only items at the limit: nothing else tells "at least" from "more than" every time.
      add(list(box, f, ...several(f), [limit, limit]));
      add(list(box, f, ...several(f), [larger(min, limit - 1n), smaller(max, limit + 1n)]));
    }
    const change = answer.change;
    const needed = fieldsOf([...(change ? [change.to] : []), ...answer.keep.map((k) => k.than)]);
    if (change && divides(change.to) && !needed.has(f)) {
      let point: Point;
      let item: bigint;
      const draw = () => {
        point = sample(full, true);
        item = rng(min, max);
        const kept = answer.keep.every((k) =>
          test(k.op, compare(whole(item), value(k.than, point))),
        );
        return kept ? value(change.to, point, item) : undefined;
      };
      roundings(change.round, draw, () =>
        add(list(fix(point, needed), f, ...several(f), [item, item])),
      );
      for (let i = 0; change.round === "nearest" && i < 20; i++) {
        const point = sample(full, true);
        const x = half((x) => value(change.to, point, x), one[f].min, one[f].max);
        if (x === undefined) continue;
        if (!answer.keep.every((k) => test(k.op, compare(whole(x), value(k.than, point)))))
          continue;
        add(list(fix(point, needed), f, ...several(f), [x, x]));
        break;
      }
    }
    if (answer.first) {
      const inside = (v: Frac) => floor(v) > BigInt(items!.min) && floor(v) < BigInt(items!.max);
      const found = pinned(answer.first, inside) ?? pinned(answer.first, () => true);
      if (found) {
        const n = floor(found.at);
        const clip = (v: bigint) => Number(larger(-1n, smaller(v, 101n)));
        add(list(found.box, f, items!.min, Math.min(clip(n - 1n), items!.max)));
        add(list(found.box, f, Math.max(clip(n + 1n), items!.min), items!.max));
      }
    }
  } else {
    const t = answer.total;
    const w = answer.weights;
    const total = plan.fields[t];
    const { min, max, items } = plan.fields[w];
    const give = (v: bigint, box: Spec[] | undefined) => {
      if (!box) return;
      const out = [...box];
      out[t] = { min: v, max: v };
      add(out);
    };
    const same = (v: bigint) => list(full, w, ...several(w), [v, v]);
    give(total.min, full);
    if (total.min <= 1n && total.max >= 1n && items!.max >= 2)
      give(1n, list(full, w, ...several(w, 2)));
    add(same(rng(min, max)));
    add(same(min));
    add(same(max));
    give(total.max, list(full, w, items!.max, items!.max));
    add(list(full, w, 1, 1));
  }
  return { cases: cases.slice(0, MOST_CASES), reached };
}

export const planCases = (plan: Plan): Case[] => explore(plan).cases;
