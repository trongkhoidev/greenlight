/** Filling the form with an AI that the client already uses: text out, strict text in. */
import { BLANK, EXAMPLES } from "./examples";
import type { Draft } from "./types";

const OPS = ["<", "<=", ">", ">=", "=", "!="];
const CONDITION = { left: "", op: OPS, right: "" };
/** The same shape as `Draft`: "" is any text, a list of texts is a choice. */
const SHAPE = {
  ...BLANK,
  fields: [{ name: "", kind: ["number", "list"], min: "", max: "", minItems: "", maxItems: "" }],
  answer: ["number", "list", "split"],
  round: ["", "down", "up", "nearest"],
  number: { rules: [{ when: [CONDITION], then: "" }], otherwise: "" },
  list: { ...BLANK.list, keep: [{ op: OPS, than: "" }], order: ["given", "up", "down"] },
};

export const aiPrompt = (wish: string) => `Turn my description into a JSON object for a form.

My description:
"""
${wish.trim()}
"""

Reply with one JSON object and nothing else. Use exactly these keys and the same types (all values are text, except "unique"). This is an example for another task:
${JSON.stringify(EXAMPLES[1].draft, null, 1)}

Rules:
- "fields": 1 to 6 inputs. "kind" is "number" or "list" (a list of whole numbers). "min", "max", "minItems" and "maxItems" are whole numbers written as text. A list holds at most 100 items. Only whole numbers exist, so use cents instead of euros.
- "answer": "number" (use "number.rules", tried in order, and "number.otherwise"), "list" (use "list": made from the input list named in "from", in this order: keep, change, remove repeats with "unique", sort with "order", take the "first" N) or "split" (use "split": shares of the input "total" by the input list "weights").
- "op" is one of ${OPS.join(" ")}. "order" is "given", "up" or "down".
- Formulas use input names, whole numbers, + - * / ( ) %, min(a, b), max(a, b), rounddown(x), roundup(x), and sum(list), count(list), smallest(list), largest(list). In "list.change", item is the current item.
- "round" is "down", "up", "nearest" or "". If I did not say how to round or what happens exactly at a limit, do not guess: leave "round" as "" and name the open question in "about".
- Names start with a letter and use letters, digits and spaces only.
- Leave parts that are not needed as they are in an empty form: "" or [].`;

function fits(shape: unknown, value: unknown, path: string): void {
  const fail = (wanted: string) => {
    throw new Error(`The reply does not fit the form: ${path || "it"} must be ${wanted}.`);
  };
  if (Array.isArray(shape) && typeof shape[0] === "string") {
    if (!shape.includes(value)) fail(`one of ${shape.map((option) => `"${option}"`).join(", ")}`);
  } else if (Array.isArray(shape)) {
    if (!Array.isArray(value) || value.length > 6) return fail("a list of at most 6 entries");
    value.forEach((entry, i) => fits(shape[0], entry, `${path}.${i}`));
  } else if (typeof shape === "object") {
    if (typeof value !== "object" || !value || Array.isArray(value)) return fail("an object");
    const wanted = Object.keys(shape!);
    const extra = Object.keys(value).find((key) => !wanted.includes(key));
    if (extra) throw new Error(`The reply does not fit the form: "${extra}" is not part of it.`);
    for (const key of wanted)
      fits(
        (shape as Record<string, unknown>)[key],
        (value as Record<string, unknown>)[key],
        path ? `${path}.${key}` : key,
      );
  } else if (typeof value !== typeof shape) {
    fail(typeof shape === "string" ? "text" : "true or false");
  } else if (typeof value === "string" && value.length > 400) {
    fail("at most 400 characters");
  }
}

/** Accepts only a complete form. What it says is reviewed like a form typed by hand. */
export function parseDraft(reply: string): Draft {
  const text = reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  if (text.length > 20_000) throw new Error("The reply is too long.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Paste the whole reply. It must be one JSON object, from { to }.");
  }
  fits(SHAPE, value, "");
  const draft = value as Draft;
  if (draft.fields.length === 0) throw new Error("The reply has no inputs.");
  return draft;
}
