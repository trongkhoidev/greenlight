/** Proves the checks work by running the finished suite against wrong solutions. */
import { writeMemory, writePlan } from "./codec";
import type { Plan } from "./types";
import { wrongPlans } from "./wrong";

export type RunSuite = (
  suite: Uint8Array,
  solution: Uint8Array,
  seed: Uint8Array,
  cases: number,
  fuel: bigint,
) => bigint;

export interface Check {
  label: string;
  /** The reference, which must pass. */
  right: boolean;
  runs: number;
  /** Runs that ended in a wrong answer. */
  caught: number;
  /** Any other error, which proves nothing. */
  failed?: string;
}

// Wrong solutions get all the fuel there is, so that slowness is not taken for a wrong answer.
const MOST_FUEL = 10_000_000n;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function* runEvidence(opts: {
  runSuite: RunSuite;
  suite: Uint8Array;
  solution: Uint8Array;
  plan: Plan;
  cases: number;
  fuel: bigint;
  runs?: number;
  random?: (n: number) => Uint8Array;
}): AsyncGenerator<Check> {
  const { runSuite, plan, cases, runs = 20 } = opts;
  const random = opts.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
  const suite = writePlan(opts.suite, plan);
  const reference = writePlan(opts.solution, plan);
  const checks = [
    { label: "Follows your rules exactly", right: true, code: reference, fuel: opts.fuel },
    ...wrongPlans(plan).map((wrong) => ({
      label: wrong.label,
      right: false,
      code: writePlan(opts.solution, wrong.plan),
      fuel: MOST_FUEL,
    })),
    {
      label: "Memorised the answers of an earlier run",
      right: false,
      code: writeMemory(reference, random(32), Math.min(cases, 255)),
      fuel: MOST_FUEL,
    },
  ];
  for (const { label, right, code, fuel } of checks) {
    const check: Check = { label, right, runs: 0, caught: 0 };
    while (check.runs < runs) {
      try {
        runSuite(suite, code, random(32), cases, fuel);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (!/^Case \d+ gave a wrong answer$/.test(message)) {
          check.failed = message;
          break;
        }
        check.caught++;
      }
      if (++check.runs % 4 === 0) await pause();
    }
    yield check;
    await pause();
  }
}
