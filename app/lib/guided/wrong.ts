/** Deliberately wrong solutions, made by changing the client's plan. */
import { encodePlan } from "./codec";
import { divides, printFormula } from "./formula";
import type { Answer, Condition, Expr, Op, Plan, Round } from "./types";
import { formatValue } from "./words";

const MOST = 16;
const WORDS: Record<Op, string> = {
  "<": "less than ",
  "<=": "at most ",
  ">": "more than ",
  ">=": "at least ",
  "=": "",
  "!=": "not ",
};
const FLIPPED: Partial<Record<Op, Op>> = { "<": "<=", "<=": "<", ">": ">=", ">=": ">" };
const ROUNDED: Record<Round, string> = { down: "down", up: "up", nearest: "to the nearest" };
const ROUNDS = Object.keys(ROUNDED) as Round[];

type Wrong = [label: string, answer: Answer];

const constant = (value: bigint): Expr => ({ kind: "const", value });

/** The formula with one input replaced by its smallest possible value. */
function without(e: Expr, f: number, plan: Plan): Expr {
  if ("left" in e)
    return { kind: e.kind, left: without(e.left, f, plan), right: without(e.right, f, plan) };
  if ("of" in e) return { kind: e.kind, of: without(e.of, f, plan) };
  if (!("field" in e) || e.field !== f) return e;
  const { min, items } = plan.fields[f];
  if (e.kind === "count") return constant(BigInt(items!.min));
  if (e.kind === "sum") return constant(min * BigInt(min < 0n ? items!.max : items!.min));
  return constant(min);
}

/** One group per kind of mistake, so that the limit can take some of each. */
function mistakes(plan: Plan): Wrong[][] {
  const names = plan.fields.map((f) => f.name);
  const say = (e: Expr) => (e.kind === "const" ? formatValue(e.value) : printFormula(e, names));
  const tie = ({ left, right }: Pick<Condition, "left" | "right">) => {
    const limit = [right, left].find((side) => side.kind === "const");
    return `treating ${limit ? `exactly ${say(limit)}` : "equal values"} the other way`;
  };
  const roundings = (now: Round, make: (round: Round) => Answer): Wrong[] =>
    ROUNDS.filter((r) => r !== now).map((r) => [
      `Rounds ${ROUNDED[r]} instead of ${ROUNDED[now]}`,
      make(r),
    ]);
  const answer = plan.answer;

  if (answer.kind === "number") {
    const { rules, otherwise } = answer;
    const when = (conditions: Condition[]) =>
      `“When ${conditions.map((c) => `${say(c.left)} is ${WORDS[c.op]}${say(c.right)}`).join(" and ")}”`;
    const map = (change: (e: Expr) => Expr): Answer => ({
      ...answer,
      rules: rules.map((rule) => ({
        when: rule.when.map((c) => ({ op: c.op, left: change(c.left), right: change(c.right) })),
        then: change(rule.then),
      })),
      otherwise: change(otherwise),
    });
    const plusOne = (e: Expr): Expr => ({ kind: "+", left: e, right: constant(1n) });
    return [
      [["Always answers 0", { ...answer, rules: [], otherwise: constant(0n) }]],
      rules.map((rule, k) => [
        `Ignores the rule ${when(rule.when)}`,
        { ...answer, rules: rules.filter((_, i) => i !== k) },
      ]),
      rules.flatMap((rule, k) =>
        rule.when.flatMap((c, j): Wrong[] => {
          const op = FLIPPED[c.op];
          if (!op) return [];
          const changed = rule.when.map((other, i) => (i === j ? { ...c, op } : other));
          return [
            [
              `Gets the limit wrong in ${when(rule.when)} by ${tie(c)}`,
              {
                ...answer,
                rules: rules.map((r, i) => (i === k ? { ...r, when: changed } : r)),
              },
            ],
          ];
        }),
      ),
      rules.flatMap((rule, k) =>
        rule.when.length < 2
          ? []
          : rule.when.map((c, j): Wrong => [
              `Forgets the condition “${say(c.left)} is ${WORDS[c.op]}${say(c.right)}”`,
              {
                ...answer,
                rules: rules.map((r, i) =>
                  i === k ? { ...r, when: r.when.filter((_, n) => n !== j) } : r,
                ),
              },
            ]),
      ),
      rules
        .slice(1)
        .map((rule, k) => [
          `Checks rule ${k + 2} before rule ${k + 1}`,
          { ...answer, rules: [...rules.slice(0, k), rule, rules[k], ...rules.slice(k + 2)] },
        ]),
      [...rules.map((r) => r.then), otherwise].some(divides)
        ? roundings(answer.round, (round) => ({ ...answer, round }))
        : [],
      names.map((name, f) => [`Ignores ${name}`, map((e) => without(e, f, plan))]),
      [
        [
          "Answers one too many",
          {
            ...answer,
            rules: rules.map((r) => ({ ...r, then: plusOne(r.then) })),
            otherwise: plusOne(otherwise),
          },
        ],
      ],
      rules.length > 1
        ? [
            [
              "Applies the last rule first",
              { ...answer, rules: [rules.at(-1)!, ...rules.slice(0, -1)] },
            ],
          ]
        : [],
    ];
  }

  if (answer.kind === "split") {
    const total: Expr = { kind: "field", field: answer.total };
    const part: Expr = {
      kind: "/",
      left: { kind: "*", left: total, right: { kind: "item" } },
      right: { kind: "sum", field: answer.weights },
    };
    const each = (to?: Expr, round: Round = "down"): Answer => ({
      kind: "list",
      from: answer.weights,
      keep: [],
      ...(to && { change: { to, round } }),
      unique: false,
      order: "given",
    });
    const same: Expr = {
      kind: "/",
      left: total,
      right: { kind: "count", field: answer.weights },
    };
    return [
      [
        ["Rounds every share down and loses the rest", each(part)],
        ["Rounds every share up", each(part, "up")],
        ["Rounds every share to the nearest", each(part, "nearest")],
        ["Gives everybody the same share", each(same)],
        ["Returns the weights", each()],
      ],
    ];
  }

  const { from, keep, change, first } = answer;
  const bare: Answer = { kind: "list", from, keep: [], unique: false, order: "given" };
  const wrong: Wrong[] = [
    ["Returns the list unchanged", bare],
    ["Returns an empty list", { ...bare, first: constant(0n) }],
  ];
  keep.forEach(({ op, than }, k) => {
    const words = `items that are ${WORDS[op]}${say(than)}`;
    wrong.push([
      `Forgets to keep only the ${words}`,
      { ...answer, keep: keep.filter((_, i) => i !== k) },
    ]);
    const flipped = FLIPPED[op];
    if (flipped)
      wrong.push([
        `Gets the limit wrong in “Keep only ${words}” by ${tie({ left: { kind: "item" }, right: than })}`,
        { ...answer, keep: keep.map((other, i) => (i === k ? { op: flipped, than } : other)) },
      ]);
  });
  if (change) {
    wrong.push(["Forgets to change each item", { ...answer, change: undefined }]);
    if (divides(change.to))
      wrong.push(
        ...roundings(change.round, (round) => ({ ...answer, change: { ...change, round } })),
      );
  }
  wrong.push([
    answer.unique ? "Keeps repeated items" : "Removes repeated items",
    { ...answer, unique: !answer.unique },
  ]);
  if (answer.order !== "given") {
    const order = answer.order === "up" ? "down" : "up";
    wrong.push(["Does not sort", { ...answer, order: "given" }]);
    wrong.push(["Sorts the other way", { ...answer, order }]);
  }
  if (first)
    wrong.push([`Forgets to stop after the first ${say(first)}`, { ...answer, first: undefined }]);
  else {
    const length: Expr = { kind: "count", field: from };
    wrong.push([
      "Loses the last item",
      { ...answer, first: { kind: "-", left: length, right: constant(1n) } },
    ]);
  }
  return [wrong];
}

export function wrongPlans(plan: Plan): { label: string; plan: Plan }[] {
  const seen = new Set([String(encodePlan({ ...plan, cases: [] }))]);
  const groups = mistakes(plan).map((group) =>
    group.flatMap(([label, answer]) => {
      const changed: Plan = { ...plan, answer, cases: [] };
      try {
        const bytes = String(encodePlan(changed));
        if (seen.has(bytes)) return [];
        seen.add(bytes);
      } catch {
        return []; // Too long for the slot.
      }
      return [{ label, plan: changed }];
    }),
  );
  const chosen = new Set(
    Array.from({ length: Math.max(...groups.map((g) => g.length)) }, (_, i) =>
      groups.flatMap((group) => group.slice(i, i + 1)),
    )
      .flat()
      .slice(0, MOST),
  );
  return groups.flat().filter((wrong) => chosen.has(wrong));
}
