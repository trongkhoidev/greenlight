/** What a guided plan asks for, and proof that its tests work. Used by clients and solvers. */
import { useCallback, useEffect, useState } from "react";
import { randomBytes } from "../lib/greenlight";
import { encodeValues, writePlan } from "../lib/guided/codec";
import { previewCases, type Example } from "../lib/guided/engine";
import { runEvidence, type Check } from "../lib/guided/evidence";
import { countCases } from "../lib/guided/review";
import type { Plan, Value } from "../lib/guided/types";
import {
  describeCase,
  describeField,
  describeRules,
  formatValue,
  starterCode,
} from "../lib/guided/words";
import { core } from "./core";
import { guidedModules } from "./examples";
import { download } from "./store";
import { Button, Notice, useAction } from "./ui";

const SHOWN = 8;
const brief = (value: Value) =>
  Array.isArray(value) && value.length > SHOWN
    ? `${formatValue(value.slice(0, SHOWN)).slice(0, -1)}, … ${value.length} items]`
    : formatValue(value);

export function Rules({ plan }: { plan: Plan }) {
  return (
    <div className="rules stack">
      <div>
        <h3>The code is given</h3>
        <ul>
          {plan.fields.map((field) => (
            <li key={field.name}>
              <strong>{field.name}</strong>, {describeField(field)}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3>It must answer with {plan.answerName}</h3>
        <ol>
          {describeRules(plan).map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** Real test cases, drawn and answered by the modules themselves. */
export function Examples({ plan, count }: { plan: Plan; count: number }) {
  const [examples, setExamples] = useState<Example[]>();
  const { busy, error, run } = useAction();
  const draw = useCallback(
    () =>
      run(async () => {
        const { suite, solution } = await guidedModules();
        const [tests, answers] = [writePlan(suite, plan), writePlan(solution, plan)];
        setExamples(await previewCases(tests, answers, plan, randomBytes(), count));
      }),
    [plan, count],
  );
  useEffect(() => {
    setExamples(undefined);
    void draw();
  }, [draw]);
  return (
    <>
      <ul className="examples" tabIndex={0} aria-label="Test cases and their answers">
        {examples?.map(({ inputs, answer }, i) => (
          <li key={i}>
            <p>
              {plan.fields.map((field, n) => (
                <span key={field.name} className="given">
                  {field.name} <strong>{brief(inputs[n])}</strong>
                </span>
              ))}
              <span className="gives">
                {plan.answerName} <strong>{brief(answer)}</strong>
              </span>
            </p>
            <p className="hint">{describeCase(plan, i)}</p>
          </li>
        ))}
      </ul>
      {plan.answer.kind === "split" && (
        <p className="hint">
          A split can have several right answers. This is one of them, and the tests accept them
          all.
        </p>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="row">
        <Button kind="quiet" aria-disabled={busy} onClick={() => void (busy || draw())}>
          Draw other numbers
        </Button>
      </div>
    </>
  );
}

export interface EvidenceResult {
  /** The tests accept code that follows the rules. */
  sound: boolean;
  /** Wrong solutions that got through at least once, or could not be tried. */
  missed: number;
}

function outcome({ right, caught, runs, failed }: Check): [ok: boolean, text: string] {
  if (failed) return [false, `Could not be tried. ${failed}`];
  if (right) {
    return caught === 0
      ? [true, `Passes all ${runs} runs`]
      : [false, `Refused in ${caught} of ${runs} runs`];
  }
  if (caught === runs) return [true, `Caught in all ${runs} runs`];
  return [false, caught ? `Caught in only ${caught} of ${runs} runs` : "Not caught"];
}

/** Runs the finished tests against right and wrong code in this tab. */
export function Evidence({
  plan,
  cases,
  fuel,
  auto,
  onResult,
}: {
  plan: Plan;
  cases: number;
  fuel: bigint;
  auto?: boolean;
  onResult?: (result: EvidenceResult | undefined) => void;
}) {
  const [checks, setChecks] = useState<Check[]>([]);
  const [round, setRound] = useState(auto ? 1 : 0);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let current = true;
    setChecks([]);
    setDone(false);
    setError(undefined);
    onResult?.(undefined);
    if (round === 0) return;
    void (async () => {
      const [{ runSuite }, modules] = await Promise.all([core(), guidedModules()]);
      const found: Check[] = [];
      for await (const check of runEvidence({ runSuite, ...modules, plan, cases, fuel })) {
        if (!current) return;
        found.push(check);
        setChecks([...found]);
      }
      if (!current) return;
      setDone(true);
      onResult?.({
        sound: found.some((check) => check.right && outcome(check)[0]),
        missed: found.filter((check) => !check.right && !outcome(check)[0]).length,
      });
    })().catch((reason) => current && setError(String(reason?.message ?? reason)));
    return () => {
      current = false;
    };
  }, [plan, cases, fuel, round]);

  const running = round > 0 && !done && !error;
  return (
    <>
      {checks.length > 0 && (
        <ul className="checks">
          {checks.map((check) => {
            const [ok, text] = outcome(check);
            return (
              <li key={check.label}>
                <span>{check.label}</span>
                <span className={ok ? "good-text" : "bad-text"}>
                  <span aria-hidden>{ok ? "✓" : "✕"}</span> {text}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="row">
        <Button
          kind="quiet"
          aria-disabled={running}
          onClick={() => running || setRound((n) => n + 1)}
        >
          {running ? "Trying solutions" : round ? "Run again" : "Try wrong solutions"}
        </Button>
        <span className="hint" aria-live="polite">
          {done && `${checks.length} solutions tried in this tab, each with new random cases.`}
        </span>
      </div>
    </>
  );
}

const bytes = (data: Uint8Array) =>
  Array.from(data, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .replace(/.{16}(?=.)/g, "$& ");

/** For the developer: the exact bytes, one worked example and a file to start from. */
export function SolverGuide({ plan, id }: { plan: Plan; id: number }) {
  const [example, setExample] = useState<Example>();
  const { error, run } = useAction();
  useEffect(() => {
    void run(async () => {
      const { suite, solution } = await guidedModules();
      const [tests, answers] = [writePlan(suite, plan), writePlan(solution, plan)];
      const drawn = await previewCases(tests, answers, plan, randomBytes(), plan.cases.length + 4);
      // The shortest one that is not all zeros is the easiest to read.
      const size = ({ inputs }: Example) => encodeValues(inputs).length;
      const plain = drawn.filter(({ answer }) => encodeValues([answer]).some((byte) => byte > 0));
      setExample((plain.length ? plain : drawn).sort((a, b) => size(a) - size(b))[0]);
    });
  }, [plan]);
  return (
    <>
      <p>
        Every number is 8 bytes, a signed 64-bit integer in little-endian order. A list is its
        number of items, then the items. Inputs follow each other in the order above.
      </p>
      {example && (
        <dl className="bytes">
          {plan.fields.map((field, i) => (
            <div key={field.name}>
              <dt>
                {field.name} {formatValue(example.inputs[i])}
              </dt>
              <dd className="mono">{bytes(encodeValues([example.inputs[i]]))}</dd>
            </div>
          ))}
          <div>
            <dt>
              Answer: {plan.answerName} {formatValue(example.answer)}
            </dt>
            <dd className="mono">{bytes(encodeValues([example.answer]))}</dd>
          </div>
        </dl>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      <p className="muted">
        The Rust starter file handles the bytes and has one empty function to fill in. Other
        languages work too if they compile to WebAssembly without imports.
      </p>
      <div className="row">
        <Button kind="quiet" onClick={() => download(`solution-${id}.rs`, starterCode(plan))}>
          Download the starter file
        </Button>
      </div>
    </>
  );
}

export const enoughRandomCases = (plan: Plan, cases: number) =>
  cases >= countCases(plan).special + 8;
