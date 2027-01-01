/** Runs the two prebuilt modules directly, for previews only. The runner decides what passes. */
import { decodeValues, encodeValues } from "./codec";
import type { Plan, Value } from "./types";

export interface Example {
  inputs: Value[];
  answer: Value;
}

interface Exports {
  memory: WebAssembly.Memory;
  buffer(): bigint;
  generate(index: number): bigint;
  solve(length: number): bigint;
}

// Every i64 result packs `address << 32 | length`.
const unpack = (packed: bigint) => [
  Number(BigInt.asUintN(64, packed) >> 32n),
  Number(BigInt.asUintN(32, packed)),
];

async function load(module: Uint8Array) {
  const { instance } = await WebAssembly.instantiate(new Uint8Array(module));
  const exports = instance.exports as unknown as Exports;
  return {
    exports,
    write(bytes: Uint8Array) {
      const [address, capacity] = unpack(exports.buffer());
      if (bytes.length > capacity) throw new Error("These inputs are too large for the module.");
      new Uint8Array(exports.memory.buffer).set(bytes, address);
    },
    read(packed: bigint) {
      const [address, length] = unpack(packed);
      return new Uint8Array(exports.memory.buffer, address, length).slice();
    },
  };
}

function solve(code: Awaited<ReturnType<typeof load>>, plan: Plan, input: Uint8Array): Value {
  code.write(input);
  const output = code.read(code.exports.solve(input.length));
  return decodeValues(output, [plan.answer.kind === "number" ? "number" : "list"])[0];
}

/** Both modules must already hold the plan. */
export async function previewCases(
  suite: Uint8Array,
  solution: Uint8Array,
  plan: Plan,
  seed: Uint8Array,
  count: number,
): Promise<Example[]> {
  const [tests, code] = await Promise.all([load(suite), load(solution)]);
  const kinds = plan.fields.map((field) => (field.items ? "list" : "number"));
  return Array.from({ length: count }, (_, index) => {
    tests.write(seed);
    const input = tests.read(tests.exports.generate(index));
    return { inputs: decodeValues(input, kinds), answer: solve(code, plan, input) };
  });
}

export async function answerFor(solution: Uint8Array, plan: Plan, inputs: Value[]): Promise<Value> {
  return solve(await load(solution), plan, encodeValues(inputs));
}
