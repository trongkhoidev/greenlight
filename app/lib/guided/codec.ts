/** The bytes of a plan, inputs and answers. The format is in docs/guided-suites.md. */
import type { Answer, Expr, Op, Order, Plan, Round, Spec, Value } from "./types";

export const SLOT = 4096;
const PLAN_MAGIC = "GLPLAN01";
const MEMORY_MAGIC = "GLMEMO01";
const OPS: Op[] = ["<", "<=", ">", ">=", "=", "!="];
const ROUNDS: Round[] = ["down", "up", "nearest"];
const ORDERS: Order[] = ["given", "up", "down"];
const OPCODES: Record<Expr["kind"], number> = {
  const: 1,
  field: 2,
  sum: 3,
  count: 4,
  smallest: 5,
  largest: 6,
  item: 7,
  "+": 10,
  "-": 11,
  "*": 12,
  "/": 13,
  min: 14,
  max: 15,
  floor: 16,
  ceil: 17,
};
const KINDS: (Expr["kind"] | undefined)[] = [];
for (const [kind, code] of Object.entries(OPCODES)) KINDS[code] = kind as Expr["kind"];

const fitsI64 = (value: bigint) => BigInt.asIntN(64, value) === value;

/** The payload only, without the magic and length. */
export function encodePlan(plan: Plan): Uint8Array {
  const out: number[] = [];
  const uint = (value: number | bigint) => {
    let rest = BigInt(value);
    if (rest < 0n) throw new Error("A count cannot be negative.");
    do {
      const low = Number(rest & 127n);
      rest >>= 7n;
      out.push(rest ? low | 128 : low);
    } while (rest);
  };
  const int = (value: bigint) => {
    if (!fitsI64(value)) throw new Error("A number is too large.");
    uint(value < 0n ? -value * 2n - 1n : value * 2n);
  };
  const text = (value: string) => {
    const bytes = new TextEncoder().encode(value);
    uint(bytes.length);
    for (const byte of bytes) out.push(byte);
  };
  const postfix = (e: Expr) => {
    if ("left" in e) {
      postfix(e.left);
      postfix(e.right);
    } else if ("of" in e) postfix(e.of);
    out.push(OPCODES[e.kind]);
    if (e.kind === "const") int(e.value);
    else if ("field" in e) out.push(e.field);
  };
  const expr = (e: Expr) => {
    postfix(e);
    out.push(0);
  };
  const spec = (value: Spec, list: boolean) => {
    int(value.min);
    int(value.max);
    if (list) {
      uint(value.items!.min);
      uint(value.items!.max);
    }
  };

  uint(plan.fields.length);
  for (const field of plan.fields) {
    out.push(field.items ? 1 : 0);
    spec(field, !!field.items);
  }

  const { answer } = plan;
  if (answer.kind === "number") {
    out.push(0, ROUNDS.indexOf(answer.round));
    uint(answer.rules.length);
    for (const rule of answer.rules) {
      uint(rule.when.length);
      for (const condition of rule.when) {
        out.push(OPS.indexOf(condition.op));
        expr(condition.left);
        expr(condition.right);
      }
      expr(rule.then);
    }
    expr(answer.otherwise);
  } else if (answer.kind === "list") {
    out.push(1, answer.from);
    uint(answer.keep.length);
    for (const keep of answer.keep) {
      out.push(OPS.indexOf(keep.op));
      expr(keep.than);
    }
    out.push(answer.change ? 1 : 0);
    if (answer.change) {
      expr(answer.change.to);
      out.push(ROUNDS.indexOf(answer.change.round));
    }
    out.push(answer.unique ? 1 : 0, ORDERS.indexOf(answer.order), answer.first ? 1 : 0);
    if (answer.first) expr(answer.first);
  } else out.push(2, answer.total, answer.weights);

  uint(plan.cases.length);
  for (const narrowed of plan.cases) {
    uint(narrowed.length);
    for (const { field, spec: value } of narrowed) {
      out.push(field);
      spec(value, !!plan.fields[field].items);
    }
  }

  text(plan.about);
  for (const field of plan.fields) text(field.name);
  text(plan.answerName);

  if (out.length > SLOT - 10)
    throw new Error("This plan is too long. Shorten the description or remove rules.");
  const payload = Uint8Array.from(out);
  // A second copy of a magic would make the patched module impossible to patch again.
  const ascii = new TextDecoder("latin1").decode(payload);
  if (ascii.includes(PLAN_MAGIC) || ascii.includes(MEMORY_MAGIC))
    throw new Error(`The text of a plan cannot contain ${PLAN_MAGIC} or ${MEMORY_MAGIC}.`);
  return payload;
}

export function decodePlan(payload: Uint8Array): Plan {
  let at = 0;
  const bad = (): never => {
    throw new Error("This plan cannot be read.");
  };
  const byte = () => (at < payload.length ? payload[at++] : bad());
  const below = (limit: number) => {
    const value = byte();
    return value < limit ? value : bad();
  };
  const uint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const next = byte();
      value |= BigInt(next & 127) << shift;
      if (!(next & 128)) return value >> 64n ? bad() : value;
    }
    return bad();
  };
  const int = () => {
    const value = uint();
    return value & 1n ? -(value >> 1n) - 1n : value >> 1n;
  };
  const count = (limit: number) => {
    const value = uint();
    return value <= BigInt(limit) ? Number(value) : bad();
  };
  const many = <T>(limit: number, read: () => T): T[] => Array.from({ length: count(limit) }, read);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const text = () => {
    const length = count(SLOT);
    if (at + length > payload.length) bad();
    return decoder.decode(payload.subarray(at, (at += length)));
  };
  const spec = (list: boolean): Spec => {
    const value: Spec = { min: int(), max: int() };
    if (list) value.items = { min: count(100), max: count(100) };
    return value;
  };

  const specs = many(6, () => spec(below(2) === 1));
  if (!specs.length) bad();
  const field = (list: boolean) => {
    const index = below(specs.length);
    return !!specs[index].items === list ? index : bad();
  };
  const expr = (item = false): Expr => {
    const stack: Expr[] = [];
    const pop = () => stack.pop() ?? bad();
    let nodes = 0;
    for (let code = byte(); code; code = byte()) {
      const kind = KINDS[code] ?? bad();
      if (++nodes > 64) bad();
      if (kind === "const") stack.push({ kind, value: int() });
      else if (kind === "item") stack.push(item ? { kind } : bad());
      else if (kind === "field") stack.push({ kind, field: field(false) });
      else if (kind === "sum" || kind === "count" || kind === "smallest" || kind === "largest")
        stack.push({ kind, field: field(true) });
      else if (kind === "floor" || kind === "ceil") stack.push({ kind, of: pop() });
      else {
        const right = pop();
        stack.push({ kind, left: pop(), right });
      }
      if (stack.length > 16) bad();
    }
    return stack.length === 1 ? stack[0] : bad();
  };

  let answer: Answer;
  const tag = below(3);
  if (tag === 0) {
    const round = ROUNDS[below(3)];
    const rules = many(6, () => ({
      when: many(4, () => ({ op: OPS[below(6)], left: expr(), right: expr() })),
      then: expr(),
    }));
    answer = { kind: "number", rules, otherwise: expr(), round };
  } else if (tag === 1) {
    const from = field(true);
    const keep = many(4, () => ({ op: OPS[below(6)], than: expr() }));
    const change = below(2) ? { to: expr(true), round: ROUNDS[below(3)] } : undefined;
    const unique = below(2) === 1;
    const order = ORDERS[below(3)];
    const first = below(2) ? expr() : undefined;
    answer = { kind: "list", from, keep, unique, order };
    if (change) answer.change = change;
    if (first) answer.first = first;
  } else answer = { kind: "split", total: field(false), weights: field(true) };

  const cases = many(64, () => {
    let last = -1;
    return many(specs.length, () => {
      const index = below(specs.length);
      if (index <= last) bad();
      last = index;
      return { field: index, spec: spec(!!specs[index].items) };
    });
  });

  const about = text();
  const fields = specs.map((value) => ({ name: text(), ...value }));
  const answerName = text();
  if (at !== payload.length) bad();
  return { about, fields, answerName, answer, cases };
}

/** Where the one slot that starts with `magic` is. */
function slotAt(module: Uint8Array, magic: string, size: number): number {
  const bytes = new TextEncoder().encode(magic);
  const found: number[] = [];
  for (let i = module.indexOf(bytes[0]); i >= 0; i = module.indexOf(bytes[0], i + 1))
    if (bytes.every((byte, j) => module[i + j] === byte)) found.push(i);
  if (found.length !== 1 || found[0] + size > module.length)
    throw new Error(`This module does not have exactly one ${magic} slot.`);
  return found[0];
}

/** A copy of the module with the plan in its slot. */
export function writePlan(module: Uint8Array, plan: Plan): Uint8Array {
  const payload = encodePlan(plan);
  const at = slotAt(module, PLAN_MAGIC, SLOT);
  const out = new Uint8Array(module);
  out.fill(0, at + 8, at + SLOT);
  new DataView(out.buffer).setUint16(at + 8, payload.length, true);
  out.set(payload, at + 10);
  return out;
}

/** The plan, only if `suite` is exactly what `writePlan` makes from `template`. */
export function readPlan(template: Uint8Array, suite: Uint8Array): Plan | null {
  try {
    const at = slotAt(template, PLAN_MAGIC, SLOT);
    const length = suite[at + 8] | (suite[at + 9] << 8);
    const plan = decodePlan(suite.subarray(at + 10, at + 10 + length));
    const expected = writePlan(template, plan);
    const same = expected.length === suite.length && expected.every((b, i) => b === suite[i]);
    return same ? plan : null;
  } catch {
    return null;
  }
}

/** A copy of the module that will remember `cases` cases of the run with `seed`. */
export function writeMemory(module: Uint8Array, seed: Uint8Array, cases: number): Uint8Array {
  if (seed.length !== 32 || !Number.isInteger(cases) || cases < 1 || cases > 255)
    throw new Error("The memory needs a 32 byte seed and 1 to 255 cases.");
  const at = slotAt(module, MEMORY_MAGIC, 8 + 1 + 32);
  const out = new Uint8Array(module);
  out[at + 8] = cases;
  out.set(seed, at + 9);
  return out;
}

export function encodeValues(values: Value[]): Uint8Array {
  const words = values.flatMap((v) => (Array.isArray(v) ? [BigInt(v.length), ...v] : [v]));
  const out = new Uint8Array(words.length * 8);
  const view = new DataView(out.buffer);
  words.forEach((word, i) => {
    if (!fitsI64(word)) throw new Error("A number is too large.");
    view.setBigInt64(i * 8, word, true);
  });
  return out;
}

export function decodeValues(bytes: Uint8Array, kinds: ("number" | "list")[]): Value[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bad = () => new Error("These values have the wrong length.");
  let at = 0;
  const word = () => {
    if (at + 8 > bytes.length) throw bad();
    at += 8;
    return view.getBigInt64(at - 8, true);
  };
  const values = kinds.map((kind) => {
    if (kind === "number") return word();
    const items = word();
    if (items < 0n || items * 8n > BigInt(bytes.length - at)) throw bad();
    return Array.from({ length: Number(items) }, word);
  });
  if (at !== bytes.length) throw bad();
  return values;
}
