/** Formulas as the client types them, to and from `Expr`. */
import type { Expr } from "./types";

export const RESERVED_WORDS = [
  "min",
  "max",
  "rounddown",
  "roundup",
  "sum",
  "count",
  "smallest",
  "largest",
  "item",
];

const MAX_TEXT = 300;
const MAX_NODES = 64;
const MAX_DEPTH = 16;
const I64_MAX = (1n << 63n) - 1n;
const COMMA =
  "Write numbers without commas (5000, not 5,000), and put a space after a comma that separates two values.";
const SYMBOLS: Record<string, string> = {
  "+": "+",
  "-": "-",
  "−": "-",
  "*": "*",
  "×": "*",
  "/": "/",
  "÷": "/",
  "%": "%",
  "(": "(",
  ")": ")",
  ",": ",",
};

type FieldName = { name: string; kind: "number" | "list" };
type Token =
  { at: "number" | "word" | "symbol"; text: string } | { at: "field"; text: string; field: number };

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

function lex(source: string, fields: FieldName[]): Token[] {
  // Longest first, so that "order total" wins over "order".
  const names = fields
    .map((field, index) => ({ index, name: squash(field.name).toLowerCase() }))
    .filter(({ name }) => name)
    .sort((a, b) => b.name.length - a.name.length);
  const isWord = (char = "") => /[\p{L}\p{N}_]/u.test(char);
  const tokens: Token[] = [];
  for (let at = 0; at < source.length;) {
    const rest = source.slice(at);
    if (rest[0] === " ") {
      at++;
      continue;
    }
    const known = names.find(
      ({ name }) =>
        rest.slice(0, name.length).toLowerCase() === name &&
        !(isWord(name.at(-1)) && isWord(rest[name.length])),
    );
    let token: Token;
    let length: number;
    if (known) {
      token = { at: "field", text: fields[known.index].name, field: known.index };
      length = known.name.length;
    } else if (/^\d/.test(rest)) {
      if (/^[1-9]\d{0,2}(,\d{3})+(?!\d)/.test(rest)) throw new Error(COMMA);
      const text = /^\d+(\.\d+)?/.exec(rest)![0];
      token = { at: "number", text };
      length = text.length;
    } else {
      const word = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest)?.[0];
      if (word) {
        if (!RESERVED_WORDS.includes(word.toLowerCase()))
          throw new Error(
            `Unknown word "${word}"; the names you can use are: ${fields.map((f) => f.name).join(", ")}.`,
          );
        token = { at: "word", text: word.toLowerCase() };
        length = word.length;
      } else {
        const symbol = SYMBOLS[rest[0]];
        if (!symbol) throw new Error(`"${rest[0]}" cannot be used in a formula.`);
        token = { at: "symbol", text: symbol };
        length = 1;
      }
    }
    tokens.push(token);
    at += length;
  }
  return tokens;
}

const constant = (value: bigint): Expr => ({ kind: "const", value });

/** A decimal becomes a fraction in lowest terms, so that arithmetic stays exact. */
function literal(text: string, sign: bigint): Expr {
  const [whole, part = ""] = text.split(".");
  if (part.length > 6) throw new Error("Use at most 6 digits after the decimal point.");
  let top = BigInt(whole + part);
  let bottom = 10n ** BigInt(part.length);
  let [a, b] = [top, bottom];
  while (b) [a, b] = [b, a % b];
  top /= a;
  bottom /= a;
  if (top > I64_MAX) throw new Error(`The number ${text} is too large.`);
  const value = constant(sign * top);
  return bottom === 1n ? value : { kind: "/", left: value, right: constant(bottom) };
}

function measure(expr: Expr): { nodes: number; depth: number } {
  if ("of" in expr) {
    const of = measure(expr.of);
    return { nodes: of.nodes + 1, depth: of.depth };
  }
  if (!("left" in expr)) return { nodes: 1, depth: 1 };
  const left = measure(expr.left);
  const right = measure(expr.right);
  return { nodes: left.nodes + right.nodes + 1, depth: Math.max(left.depth, right.depth + 1) };
}

export function parseFormula(text: string, fields: FieldName[], allowItem = false): Expr {
  const source = squash(text);
  if (!source) throw new Error("Enter a formula");
  const tooLong = `This formula is too long; use at most ${MAX_TEXT} characters.`;
  if (text.length > MAX_TEXT) throw new Error(tooLong);
  const tokens = lex(source, fields);
  let next = 0;

  const is = (symbol: string) => tokens[next]?.at === "symbol" && tokens[next].text === symbol;
  const eat = (symbol: string) => is(symbol) && ++next > 0;
  const unexpected = (token: Token) =>
    new Error(token.text === "," ? COMMA : `"${token.text}" is not expected here.`);
  const close = () => {
    if (eat(")")) return;
    throw tokens[next] ? unexpected(tokens[next]) : new Error("A closing bracket is missing.");
  };

  /** People write "price - 10%" and mean 90% of the price, but it would take away 0.1. */
  const plain = (e: Expr) => {
    const percent = e.kind === "/" && e.right.kind === "const" && e.right.value === 100n;
    if (percent && tokens[next - 1].text === "%")
      throw new Error(
        "A percentage has to multiply something. To take 10% off a price, write price * 90%.",
      );
    return e;
  };
  const sum = (): Expr => {
    let left = product();
    while (is("+") || is("-")) {
      plain(left);
      const kind = tokens[next++].text as "+" | "-";
      left = { kind, left, right: plain(product()) };
    }
    return left;
  };
  const product = (): Expr => {
    let left = unary();
    while (is("*") || is("/")) {
      const kind = tokens[next++].text as "*" | "/";
      left = { kind, left, right: unary() };
    }
    return left;
  };
  const unary = (): Expr => {
    if (!eat("-")) return percent(primary());
    if (tokens[next]?.at === "number") return percent(literal(tokens[next++].text, -1n));
    const of = unary();
    return of.kind === "const" ? constant(-of.value) : { kind: "-", left: constant(0n), right: of };
  };
  const percent = (expr: Expr): Expr => {
    while (eat("%")) expr = { kind: "/", left: expr, right: constant(100n) };
    return expr;
  };
  const primary = (): Expr => {
    const token = tokens[next++];
    if (!token) throw new Error("The formula stops too early.");
    if (token.at === "number") return literal(token.text, 1n);
    if (token.at === "field") {
      const name = token.text;
      if (fields[token.field].kind === "list")
        throw new Error(`"${name}" is a list, so use sum(${name}) or count(${name}).`);
      return { kind: "field", field: token.field };
    }
    if (token.at === "symbol") {
      if (token.text !== "(") throw unexpected(token);
      const inner = sum();
      close();
      return inner;
    }
    const word = token.text;
    if (word === "item") {
      if (!allowItem)
        throw new Error(`"item" can only be used in the change made to each item of a list.`);
      return { kind: "item" };
    }
    if (!eat("(")) throw new Error(`Put brackets after ${word}, as in ${word}(...).`);
    if (word === "sum" || word === "count" || word === "smallest" || word === "largest") {
      const list = tokens[next++];
      if (list?.at !== "field" || fields[list.field].kind !== "list")
        throw new Error(`${word}(...) needs the name of a list between the brackets.`);
      close();
      return { kind: word, field: list.field };
    }
    const args = [sum()];
    while (eat(",")) args.push(sum());
    close();
    if (word === "min" || word === "max") {
      if (args.length < 2)
        throw new Error(`${word} needs at least two values, as in ${word}(1, 2).`);
      return args.reduce((left, right) => ({ kind: word, left, right }));
    }
    if (args.length > 1) throw new Error(`${word} takes only one value.`);
    return { kind: word === "rounddown" ? "floor" : "ceil", of: args[0] };
  };

  const expr = sum();
  if (next < tokens.length) throw unexpected(tokens[next]);
  const { nodes, depth } = measure(expr);
  if (nodes > MAX_NODES || depth > MAX_DEPTH)
    throw new Error("This formula is too complex; split it into simpler rules.");
  // The printed form can be longer than the typed one, and it must parse again.
  const names = fields.map((field) => field.name);
  if (printFormula(expr, names).length > MAX_TEXT) throw new Error(tooLong);
  return expr;
}

/** Whether a result can need the plan's rounding: it divides outside rounddown and roundup. */
export const divides = (e: Expr): boolean =>
  "left" in e && (e.kind === "/" || divides(e.left) || divides(e.right));

export function printFormula(expr: Expr, names: string[]): string {
  const print = (e: Expr, need: number): string => {
    switch (e.kind) {
      case "const":
        return String(e.value);
      case "item":
        return "item";
      case "field":
        return names[e.field];
      case "sum":
      case "count":
      case "smallest":
      case "largest":
        return `${e.kind}(${names[e.field]})`;
      case "floor":
        return `rounddown(${print(e.of, 0)})`;
      case "ceil":
        return `roundup(${print(e.of, 0)})`;
      case "min":
      case "max": {
        const args = [e.right];
        let first = e.left;
        while (first.kind === e.kind) {
          args.unshift(first.right);
          first = first.left;
        }
        return `${e.kind}(${[first, ...args].map((arg) => print(arg, 0)).join(", ")})`;
      }
      default: {
        const level = e.kind === "+" || e.kind === "-" ? 1 : 2;
        const part = (of: Expr, needed: number) => {
          const percent =
            level === 2 &&
            of.kind === "/" &&
            of.left.kind === "const" &&
            of.right.kind === "const" &&
            of.right.value === 100n;
          return percent ? `${print(of.left, 0)}%` : print(of, needed);
        };
        const text = `${part(e.left, level)} ${e.kind} ${part(e.right, level + 1)}`;
        return level < need ? `(${text})` : text;
      }
    }
  };
  return print(expr, 0);
}
