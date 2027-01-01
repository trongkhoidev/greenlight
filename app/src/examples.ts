import guidedSolution from "../../examples/wasm/guided_solution.wasm?url";
import guidedSuite from "../../examples/wasm/guided_suite.wasm?url";
import sortSolution from "../../examples/wasm/sort_solution.wasm?url";
import sortSuite from "../../examples/wasm/sort_suite.wasm?url";
import splitSolution from "../../examples/wasm/payout_split_solution.wasm?url";
import splitSuite from "../../examples/wasm/payout_split_suite.wasm?url";
import splitWrong from "../../examples/wasm/payout_split_wrong.wasm?url";

export const SUITES = [
  {
    id: "split",
    name: "Payout split",
    title: "Split a payout without losing a stroop",
    about: "Shares must add up to the total, each within one stroop of its exact value.",
    url: splitSuite,
  },
  {
    id: "sort",
    name: "Sort numbers",
    title: "Sort 256 numbers inside a fuel limit",
    about: "Ascending u32 values with duplicates, up to 256 items.",
    url: sortSuite,
  },
];

export const SOLUTIONS = [
  { id: "split", name: "Payout split, correct", url: splitSolution },
  { id: "wrong", name: "Payout split, loses dust", url: splitWrong },
  { id: "sort", name: "Sort numbers, correct", url: sortSolution },
];

export async function load(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("The example could not be loaded");
  return new Uint8Array(await response.arrayBuffer());
}

/** The prebuilt guided modules, without a plan in them. */
export async function guidedModules() {
  const [suite, solution] = await Promise.all([load(guidedSuite), load(guidedSolution)]);
  return { suite, solution };
}
