/** Posting a bounty without writing code: describe, set the rule, check the tests, publish. */
import { useEffect, useMemo, useRef, useState } from "react";
import { aiPrompt, parseDraft } from "../../lib/guided/ai";
import { writePlan } from "../../lib/guided/codec";
import { BLANK, EXAMPLES } from "../../lib/guided/examples";
import { buildPlan, countCases, LIMITS } from "../../lib/guided/review";
import type { Draft, Op, Plan, Problem } from "../../lib/guided/types";
import { guidedModules } from "../examples";
import { Evidence, Examples, Rules, type EvidenceResult } from "../guided";
import { Button, Field, Notice, useAction } from "../ui";
import { PublishForm, wholeNumber } from "./Publish";

const STEPS = ["Describe the job", "Set the rule", "Check the tests", "Set the reward"];
const SAVED = "greenlight:draft";

const OPS: [Op, string][] = [
  [">=", "is at least"],
  [">", "is more than"],
  ["<=", "is at most"],
  ["<", "is less than"],
  ["=", "is exactly"],
  ["!=", "is not"],
];

/** A draft survives a reload, because connecting a wallet can take a visitor away. */
function restore(): { draft: Draft; title: string } {
  const first = { draft: EXAMPLES[0].draft, title: EXAMPLES[0].title };
  try {
    const { draft, title } = JSON.parse(sessionStorage.getItem(SAVED) ?? "");
    return { draft: parseDraft(JSON.stringify(draft)), title: String(title) };
  } catch {
    return first;
  }
}

type Edit = (change: (draft: Draft) => void) => void;
interface PartProps {
  draft: Draft;
  edit: Edit;
  problem: (where: string) => string | undefined;
}

function OpSelect({
  value,
  onChange,
  label,
}: {
  value: Op;
  onChange: (op: Op) => void;
  label: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as Op)}
    >
      {OPS.map(([op, text]) => (
        <option key={op} value={op}>
          {text}
        </option>
      ))}
    </select>
  );
}

/** A text box without a visible label, for boxes that read as part of a sentence. */
function Box({
  label,
  value,
  error,
  onChange,
  list,
}: {
  label: string;
  value: string;
  error?: string;
  onChange: (text: string) => void;
  list?: string;
}) {
  return (
    <div className="box">
      <input
        aria-label={label}
        aria-invalid={!!error}
        value={value}
        list={list}
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}

function Choices<T extends string>({
  legend,
  value,
  options,
  onPick,
  error,
}: {
  legend: string;
  value: T | "";
  options: [T, string, string?][];
  onPick: (value: T) => void;
  error?: string;
}) {
  return (
    <fieldset className="picker" data-invalid={error && ""} tabIndex={error ? -1 : undefined}>
      <legend>{legend}</legend>
      <div className="options">
        {options.map(([id, text, hint]) => (
          <label key={id} className="option">
            <input type="radio" name={legend} checked={value === id} onChange={() => onPick(id)} />
            <span>
              {text}
              {hint && <span className="hint">{hint}</span>}
            </span>
          </label>
        ))}
      </div>
      {error && <p className="field-error">{error}</p>}
    </fieldset>
  );
}

/** Renames an input inside every formula that uses it. */
function rename(draft: Draft, from: string, to: string) {
  // All names, longest first, so that renaming "fee" leaves "late fee" alone.
  const names = [from, ...draft.fields.map((field) => field.name.trim())]
    .filter((name) => /^[a-z][a-z0-9 ]*$/i.test(name))
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/ +/g, " +"));
  const pattern = new RegExp(`\\b(?:${names.join("|")})\\b`, "gi");
  const plain = (text: string) => text.replace(/ +/g, " ").toLowerCase();
  const swap = (text: string) =>
    text.replace(pattern, (found) => (plain(found) === plain(from) ? to : found));
  for (const rule of draft.number.rules) {
    rule.then = swap(rule.then);
    for (const condition of rule.when) {
      condition.left = swap(condition.left);
      condition.right = swap(condition.right);
    }
  }
  draft.number.otherwise = swap(draft.number.otherwise);
  for (const keep of draft.list.keep) keep.than = swap(keep.than);
  draft.list.change = swap(draft.list.change);
  draft.list.first = swap(draft.list.first);
  if (draft.list.from === from) draft.list.from = to;
  if (draft.split.total === from) draft.split.total = to;
  if (draft.split.weights === from) draft.split.weights = to;
}

function Describe({ draft, edit, problem }: PartProps) {
  const before = useRef("");
  return (
    <>
      <Field
        label="What should the code do?"
        hint="In your own words, for the developer. The tests come from the rule in the next step, not from this text."
        error={problem("about")}
      >
        {(props) => (
          <textarea
            {...props}
            rows={3}
            maxLength={LIMITS.about}
            value={draft.about}
            onChange={(event) => edit((next) => void (next.about = event.target.value))}
          />
        )}
      </Field>
      <div className="stack">
        <h3>What is the code given?</h3>
        <p className="hint">
          Whole numbers only, so count money in cents. The smallest and largest values tell the
          tests what to try.
        </p>
        {draft.fields.map((field, i) => (
          <fieldset className="input-row" key={i}>
            <legend className="sr-only">Input {i + 1}</legend>
            <Field label="Name" error={problem(`fields.${i}.name`)}>
              {(props) => (
                <input
                  {...props}
                  value={field.name}
                  autoCapitalize="off"
                  placeholder="order total"
                  onFocus={() => (before.current = field.name)}
                  onKeyDown={(event) => {
                    // Leaving the box renames the input in the rules. Enter must not skip that.
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    event.currentTarget.blur();
                    event.currentTarget.focus();
                  }}
                  onBlur={() => {
                    const old = before.current;
                    const taken = draft.fields.some(
                      (other, n) => n !== i && [old, field.name.trim()].includes(other.name.trim()),
                    );
                    if (/^[a-z][a-z0-9 ]*$/i.test(old) && field.name.trim() && !taken)
                      edit((next) => rename(next, old, field.name.trim()));
                  }}
                  onChange={(event) =>
                    edit((next) => void (next.fields[i].name = event.target.value))
                  }
                />
              )}
            </Field>
            <Field label="Type">
              {(props) => (
                <select
                  {...props}
                  value={field.kind}
                  onChange={(event) =>
                    edit(
                      (next) =>
                        void (next.fields[i].kind = event.target.value as "number" | "list"),
                    )
                  }
                >
                  <option value="number">A number</option>
                  <option value="list">A list of numbers</option>
                </select>
              )}
            </Field>
            {(
              [
                ["min", field.kind === "list" ? "Smallest item" : "Smallest"],
                ["max", field.kind === "list" ? "Largest item" : "Largest"],
                ["minItems", "Fewest items"],
                ["maxItems", "Most items"],
              ] as const
            )
              .slice(0, field.kind === "list" ? 4 : 2)
              .map(([part, label]) => (
                <Field key={part} label={label} error={problem(`fields.${i}.${part}`)}>
                  {(props) => (
                    <input
                      {...props}
                      value={field[part]}
                      onChange={(event) =>
                        edit((next) => void (next.fields[i][part] = event.target.value))
                      }
                    />
                  )}
                </Field>
              ))}
            {draft.fields.length > 1 && (
              <Button
                kind="quiet"
                aria-label={`Remove input ${field.name || i + 1}`}
                onClick={() => edit((next) => void next.fields.splice(i, 1))}
              >
                Remove
              </Button>
            )}
          </fieldset>
        ))}
        {draft.fields.length < LIMITS.fields && (
          <div className="row">
            <Button
              kind="quiet"
              onClick={() => edit((next) => void next.fields.push({ ...BLANK.fields[0] }))}
            >
              Add an input
            </Button>
          </div>
        )}
      </div>
      <Field
        label="What does it give back?"
        hint="A short name for the answer, such as delivery fee"
        error={problem("answerName")}
      >
        {(props) => (
          <input
            {...props}
            value={draft.answerName}
            autoCapitalize="off"
            onChange={(event) => edit((next) => void (next.answerName = event.target.value))}
          />
        )}
      </Field>
      <Choices
        legend="What kind of answer is it?"
        value={draft.answer}
        onPick={(answer) => edit((next) => void (next.answer = answer))}
        options={[
          ["number", "One number", "A price, a fee, a score. Use 1 for yes and 0 for no."],
          ["list", "A list", "An input list that is filtered, changed or sorted."],
          ["split", "A fair split", "A total shared by weights, with nothing lost to rounding."],
        ]}
      />
    </>
  );
}

function NumberRule({ draft, edit, problem }: PartProps) {
  const { rules, otherwise } = draft.number;
  return (
    <div className="stack">
      <p className="hint">The first rule that fits gives the answer.</p>
      {rules.map((rule, r) => (
        <fieldset
          className="rule"
          key={r}
          data-invalid={problem(`number.rules.${r}`) && ""}
          tabIndex={problem(`number.rules.${r}`) ? -1 : undefined}
          aria-describedby={problem(`number.rules.${r}`) && `rule-${r}-problem`}
        >
          <legend>Rule {r + 1}</legend>
          {rule.when.map((condition, c) => {
            const at = `number.rules.${r}.when.${c}`;
            const change = (part: Partial<typeof condition>) =>
              edit((next) => void Object.assign(next.number.rules[r].when[c], part));
            return (
              <div className="condition" key={c}>
                <span className="word">{c ? "and" : "When"}</span>
                <Box
                  label={`Rule ${r + 1}, condition ${c + 1}, what to compare`}
                  value={condition.left}
                  list="input-names"
                  error={problem(`${at}.left`)}
                  onChange={(left) => change({ left })}
                />
                <OpSelect
                  label={`Rule ${r + 1}, condition ${c + 1}, comparison`}
                  value={condition.op}
                  onChange={(op) => change({ op })}
                />
                <Box
                  label={`Rule ${r + 1}, condition ${c + 1}, limit`}
                  value={condition.right}
                  error={problem(`${at}.right`)}
                  onChange={(right) => change({ right })}
                />
                {rule.when.length > 1 && (
                  <Button
                    kind="quiet"
                    aria-label={`Remove condition ${c + 1} of rule ${r + 1}`}
                    onClick={() => edit((next) => void next.number.rules[r].when.splice(c, 1))}
                  >
                    Remove
                  </Button>
                )}
              </div>
            );
          })}
          <div className="condition">
            <span className="word">the answer is</span>
            <Box
              label={`Rule ${r + 1}, answer`}
              value={rule.then}
              error={problem(`number.rules.${r}.then`)}
              onChange={(then) => edit((next) => void (next.number.rules[r].then = then))}
            />
          </div>
          {problem(`number.rules.${r}`) && (
            <p id={`rule-${r}-problem`} className="field-error">
              {problem(`number.rules.${r}`)}
            </p>
          )}
          <div className="row">
            {rule.when.length < LIMITS.conditions && (
              <Button
                kind="quiet"
                onClick={() =>
                  edit(
                    (next) =>
                      void next.number.rules[r].when.push({ left: "", op: ">=", right: "" }),
                  )
                }
              >
                Add “and”
              </Button>
            )}
            <Button
              kind="quiet"
              aria-label={`Remove rule ${r + 1}`}
              onClick={() => edit((next) => void next.number.rules.splice(r, 1))}
            >
              Remove rule
            </Button>
          </div>
        </fieldset>
      ))}
      {rules.length < LIMITS.rules && (
        <div className="row">
          <Button
            kind="quiet"
            onClick={() =>
              edit(
                (next) =>
                  void next.number.rules.push({
                    when: [{ left: "", op: ">=", right: "" }],
                    then: "",
                  }),
              )
            }
          >
            Add a rule
          </Button>
        </div>
      )}
      <div className="rule condition">
        <span className="word">{rules.length ? "Otherwise, the answer is" : "The answer is"}</span>
        <Box
          label="Answer when no rule fits"
          value={otherwise}
          error={problem("number.otherwise")}
          onChange={(text) => edit((next) => void (next.number.otherwise = text))}
        />
      </div>
    </div>
  );
}

function PickField({
  label,
  kind,
  value,
  error,
  draft,
  onPick,
}: {
  label: string;
  kind: "number" | "list";
  value: string;
  error?: string;
  draft: Draft;
  onPick: (name: string) => void;
}) {
  return (
    <Field label={label} error={error}>
      {(props) => (
        <select
          {...props}
          value={
            draft.fields.find((field) => field.name.toLowerCase() === value.toLowerCase())?.name ??
            ""
          }
          onChange={(event) => onPick(event.target.value)}
        >
          <option value="">Choose an input</option>
          {draft.fields
            .filter((field) => field.kind === kind && field.name.trim())
            .map((field) => (
              <option key={field.name}>{field.name}</option>
            ))}
        </select>
      )}
    </Field>
  );
}

function ListRule({ draft, edit, problem }: PartProps) {
  const { list } = draft;
  const keep = list.keep[0];
  return (
    <div className="stack">
      <PickField
        label="Start with this list"
        kind="list"
        draft={draft}
        value={list.from}
        error={problem("list.from")}
        onPick={(name) => edit((next) => void (next.list.from = name))}
      />
      <p className="hint">Leave out every step you do not need. They run from top to bottom.</p>
      {list.keep.map((entry, k) => (
        <div className="rule condition" key={k}>
          <span className="word">Keep an item when it</span>
          <OpSelect
            label={`Keep step ${k + 1}, comparison`}
            value={entry.op}
            onChange={(op) => edit((next) => void (next.list.keep[k].op = op))}
          />
          <Box
            label={`Keep step ${k + 1}, limit`}
            value={entry.than}
            error={problem(`list.keep.${k}.than`)}
            onChange={(than) => edit((next) => void (next.list.keep[k].than = than))}
          />
          <Button
            kind="quiet"
            aria-label={`Remove keep step ${k + 1}`}
            onClick={() => edit((next) => void next.list.keep.splice(k, 1))}
          >
            Remove
          </Button>
        </div>
      ))}
      {list.keep.length < LIMITS.keep && (
        <div className="row">
          <Button
            kind="quiet"
            onClick={() => edit((next) => void next.list.keep.push({ op: ">=", than: "" }))}
          >
            {keep ? "Keep only some of those" : "Keep only some items"}
          </Button>
        </div>
      )}
      <Field
        label="Change each item to (optional)"
        hint="Write item for the current item, for example item * 90%"
        error={problem("list.change")}
      >
        {(props) => (
          <input
            {...props}
            value={list.change}
            autoCapitalize="off"
            onChange={(event) => edit((next) => void (next.list.change = event.target.value))}
          />
        )}
      </Field>
      <label className="option">
        <input
          type="checkbox"
          checked={list.unique}
          onChange={(event) => edit((next) => void (next.list.unique = event.target.checked))}
        />
        <span>Remove repeats and keep the first of each</span>
      </label>
      <Choices
        legend="Order"
        value={list.order}
        onPick={(order) => edit((next) => void (next.list.order = order))}
        options={[
          ["given", "As given"],
          ["up", "Low to high"],
          ["down", "High to low"],
        ]}
      />
      <Field
        label="Stop after this many items (optional)"
        hint="A number or an input name"
        error={problem("list.first")}
      >
        {(props) => (
          <input
            {...props}
            value={list.first}
            autoCapitalize="off"
            onChange={(event) => edit((next) => void (next.list.first = event.target.value))}
          />
        )}
      </Field>
    </div>
  );
}

function SplitRule({ draft, edit, problem }: PartProps) {
  return (
    <div className="stack">
      <div className="grid2">
        <PickField
          label="Share this total"
          kind="number"
          draft={draft}
          value={draft.split.total}
          error={problem("split.total")}
          onPick={(name) => edit((next) => void (next.split.total = name))}
        />
        <PickField
          label="By these weights"
          kind="list"
          draft={draft}
          value={draft.split.weights}
          error={problem("split.weights")}
          onPick={(name) => edit((next) => void (next.split.weights = name))}
        />
      </div>
      <p className="muted">
        The tests demand one share per weight, shares that add up to exactly the total, and every
        share less than 1 away from its exact part.
      </p>
    </div>
  );
}

function SetRule(props: PartProps) {
  const { draft, edit, problem } = props;
  const formulas = [
    draft.number.otherwise,
    ...draft.number.rules.map((rule) => rule.then),
    draft.list.change,
  ];
  const divides = draft.answer !== "split" && formulas.some((text) => /[/÷%.]/.test(text));
  return (
    <>
      {draft.answer !== "split" && (
        <div>
          <p>
            Write numbers and your input names (
            {draft.fields
              .map((field) => field.name.trim())
              .filter(Boolean)
              .join(", ")}
            ), with + - * / ( ) or a percentage such as 90%.
          </p>
          <details className="more">
            <summary>More you can write</summary>
            <ul>
              <li>min(a, b) and max(a, b): the smaller or larger of two values</li>
              <li>rounddown(a) and roundup(a): round in the middle of a formula</li>
              <li>
                sum(list), count(list), smallest(list) and largest(list): one number from a list
              </li>
            </ul>
          </details>
        </div>
      )}
      <datalist id="input-names">
        {draft.fields.map(({ name, kind }, i) => (
          <option key={i} value={kind === "list" ? `sum(${name})` : name} />
        ))}
      </datalist>
      {draft.answer === "number" && <NumberRule {...props} />}
      {draft.answer === "list" && <ListRule {...props} />}
      {draft.answer === "split" && <SplitRule {...props} />}
      {(divides || problem("round")) && (
        <Choices
          legend="When the result is not a whole number"
          value={draft.round}
          error={problem("round")}
          onPick={(round) => edit((next) => void (next.round = round))}
          options={[
            ["down", "Round down", "7.9 becomes 7"],
            ["up", "Round up", "7.1 becomes 8"],
            ["nearest", "Round to the nearest", "7.5 becomes 8"],
          ]}
        />
      )}
    </>
  );
}

function FillWithAi({ onDraft }: { onDraft: (draft: Draft) => void }) {
  const [wish, setWish] = useState("");
  const [reply, setReply] = useState("");
  const [copied, setCopied] = useState(false);
  const { error, run } = useAction();
  return (
    <details className="more">
      <summary>Let an AI you already use fill in the form</summary>
      <div className="stack">
        <p className="hint">
          Greenlight sends nothing. You copy a prompt into your own AI chat and paste the reply
          here. The form is then checked like one you filled in yourself, and you still approve the
          answers.
        </p>
        <Field label="Describe the job">
          {(props) => (
            <textarea
              {...props}
              rows={3}
              value={wish}
              onChange={(event) => {
                setWish(event.target.value);
                setCopied(false);
              }}
            />
          )}
        </Field>
        <div className="row">
          <Button
            kind="quiet"
            disabled={!wish.trim()}
            onClick={() =>
              run(async () => {
                await navigator.clipboard.writeText(aiPrompt(wish));
                setCopied(true);
              })
            }
          >
            Copy the prompt
          </Button>
          <span className="hint" aria-live="polite">
            {copied && "Copied. Paste it into your AI chat."}
          </span>
        </div>
        <Field label="Paste the reply">
          {(props) => (
            <textarea
              {...props}
              rows={4}
              className="mono"
              value={reply}
              onChange={(event) => setReply(event.target.value)}
            />
          )}
        </Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="row">
          <Button
            kind="quiet"
            disabled={!reply.trim()}
            onClick={() => run(async () => onDraft(parseDraft(reply)))}
          >
            Fill in the form
          </Button>
        </div>
      </div>
    </details>
  );
}

function CheckTests({
  plan,
  cases,
  fuel,
  onReady,
}: {
  plan: Plan;
  cases: number;
  fuel: bigint;
  onReady: (ready: boolean) => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [result, setResult] = useState<EvidenceResult>();
  const { special } = countCases(plan);
  useEffect(
    () => onReady(agreed && !!result?.sound && (result.missed === 0 || accepted)),
    [agreed, accepted, result],
  );
  return (
    <>
      <section className="stack">
        <h3>1. Is this what you mean?</h3>
        <Rules plan={plan} />
      </section>
      <section className="stack">
        <h3>2. Are these answers right?</h3>
        <p className="muted">
          These are real tests, answered by your rule. The first {special} aim at the places where
          code usually goes wrong, such as both sides of a limit.
        </p>
        <Examples plan={plan} count={special + 2} />
        <label className="option">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(event) => setAgreed(event.target.checked)}
          />
          <span>I read these answers and they are what I want</span>
        </label>
      </section>
      <section className="stack">
        <h3>3. Do the tests catch wrong code?</h3>
        <p className="muted">
          Your browser now runs the finished tests against one right solution and several wrong
          ones, with the same program that decides the payment.
        </p>
        <Evidence
          auto
          plan={plan}
          cases={cases}
          fuel={fuel}
          onResult={(next) => {
            setResult(next);
            setAccepted(false);
          }}
        />
        {result && !result.sound && (
          <Notice tone="bad">
            Even code that follows your rule does not pass, so nobody could be paid. Raise the work
            limit under Advanced.
          </Notice>
        )}
        {!!result?.missed && (
          <>
            <Notice tone="bad">
              Code marked with ✕ can get paid. It may give the right answers after all, for example
              when two rules agree at a limit. If not, use more test cases under Advanced, or make
              the range of your inputs smaller.
            </Notice>
            <label className="option">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(event) => setAccepted(event.target.checked)}
              />
              <span>I accept that this code can be paid</span>
            </label>
          </>
        )}
        <Notice>
          The list above covers these mistakes only, not every mistake. Of {cases} test cases,{" "}
          {cases - special} draw every number at random after a developer has locked in their code.
        </Notice>
      </section>
    </>
  );
}

export function GuidedPost() {
  const [saved] = useState(restore);
  const [draft, setDraft] = useState(saved.draft);
  const [title, setTitle] = useState(saved.title);
  const [step, setStep] = useState(0);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [plan, setPlan] = useState<Plan>();
  const [ready, setReady] = useState(false);
  const [cases, setCases] = useState("16");
  const [fuel, setFuel] = useState("1000000");
  const top = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  useEffect(() => sessionStorage.setItem(SAVED, JSON.stringify({ draft, title })), [draft, title]);
  useEffect(() => {
    if (moved.current) top.current?.focus();
    moved.current = true;
  }, [step]);
  useEffect(() => {
    document.querySelector<HTMLElement>('form :is([aria-invalid="true"], [data-invalid])')?.focus();
  }, [problems]);

  const edit: Edit = (change) => {
    const next = structuredClone(draft);
    change(next);
    setDraft(next);
    setProblems([]);
  };
  const start = (next: Draft, name: string) => {
    setDraft(next);
    setTitle(name);
    setProblems([]);
  };
  const problem = (where: string) => problems.find((found) => found.where === where)?.text;

  const recommended = plan ? countCases(plan).recommended : 16;
  const fewest = plan ? countCases(plan).special + LIMITS.randomCases : 9;
  const casesOk = wholeNumber(cases, 256) && Number(cases) >= fewest;
  const fuelOk = wholeNumber(fuel, 1e7);

  const next = () => {
    const built = buildPlan(draft);
    const first = (found: Problem) => /^(about|fields|answerName)/.test(found.where);
    const shown =
      step === 0
        ? built.problems.filter((found) => first(found))
        : step === 1
          ? built.problems
          : [];
    setProblems(shown);
    if (shown.length) return;
    if (step === 1) {
      setPlan(built.plan);
      setCases(String(countCases(built.plan!).recommended));
      setReady(false);
    }
    setStep(step + 1);
  };

  const suite = useMemo(
    () => plan && (() => guidedModules().then((modules) => writePlan(modules.suite, plan))),
    [plan],
  );

  const inline =
    /^(about|answerName|fields\.\d+\..+|round|number\.(otherwise|rules\.\d+(\..+(left|right|then))?)|list\.(from|change|first|keep\.\d+\.than)|split\..+)$/;
  /** Problems that no box on this step can show. */
  const loose = problems.filter(
    ({ where }) => !inline.test(where) || (step > 0 && /^(about|answerName|fields)/.test(where)),
  );
  const part = { draft, edit, problem };
  return (
    <div className="stack">
      <ol className="progress" aria-label="Steps">
        {STEPS.map((name, i) => (
          <li key={name} aria-current={i === step ? "step" : undefined}>
            {i < step ? (
              <button type="button" onClick={() => setStep(i)}>
                {name}
              </button>
            ) : (
              <span>{name}</span>
            )}
          </li>
        ))}
      </ol>
      <h2 ref={top} tabIndex={-1}>
        {STEPS[step]}
      </h2>
      {step < 3 && (
        <form
          className="panel stack guided"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            next();
          }}
        >
          {step === 0 && (
            <>
              <fieldset className="picker">
                <legend>Start from an example</legend>
                <div className="chips">
                  {EXAMPLES.map((example) => (
                    <button
                      key={example.id}
                      type="button"
                      className="chip"
                      onClick={() => start(example.draft, example.title)}
                    >
                      {example.name}
                    </button>
                  ))}
                  <button type="button" className="chip" onClick={() => start(BLANK, "")}>
                    Empty form
                  </button>
                </div>
              </fieldset>
              <FillWithAi onDraft={(filled) => start(filled, "")} />
              <Describe {...part} />
            </>
          )}
          {step === 1 && <SetRule {...part} />}
          {step === 2 && plan && casesOk && fuelOk && (
            <CheckTests plan={plan} cases={Number(cases)} fuel={BigInt(fuel)} onReady={setReady} />
          )}
          {step === 2 && (
            <details className="more">
              <summary>Advanced</summary>
              <div className="grid2">
                <Field
                  label="Test cases"
                  error={casesOk ? undefined : `Enter ${fewest} to 256 cases`}
                  hint={`${recommended} suit this rule. More catch rarer mistakes but make the proof slower.`}
                >
                  {(props) => (
                    <input
                      {...props}
                      inputMode="numeric"
                      value={cases}
                      onChange={(event) => setCases(event.target.value)}
                    />
                  )}
                </Field>
                <Field
                  label="Work limit per case"
                  error={fuelOk ? undefined : "Enter 1 to 10000000"}
                  hint="Roughly one unit per instruction, so very slow code fails. The command line calls it fuel."
                >
                  {(props) => (
                    <input
                      {...props}
                      inputMode="numeric"
                      value={fuel}
                      onChange={(event) => setFuel(event.target.value)}
                    />
                  )}
                </Field>
              </div>
            </details>
          )}
          {loose.length > 0 && (
            <Notice tone="bad">{loose.map((found) => found.text).join(" ")}</Notice>
          )}
          <div className="row">
            {step > 0 && (
              <Button kind="quiet" onClick={() => setStep(step - 1)}>
                Back
              </Button>
            )}
            <Button type="submit" disabled={step === 2 && !(ready && casesOk && fuelOk)}>
              Next: {STEPS[step + 1].toLowerCase()}
            </Button>
          </div>
        </form>
      )}
      {step === 3 && suite && (
        <PublishForm
          title={title}
          onTitle={setTitle}
          suite={suite}
          cases={cases}
          fuel={fuel}
          onBack={() => setStep(2)}
        >
          <Notice>
            Everybody can read your rule, and it says how to get the answer. You pay for a finished
            program that follows it, not for a secret method, so choose the reward to match.
          </Notice>
        </PublishForm>
      )}
    </div>
  );
}
