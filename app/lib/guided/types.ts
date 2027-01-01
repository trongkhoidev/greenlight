/** The declarative test plan of a guided suite. The byte format is in docs/guided-suites.md. */

export type Op = "<" | "<=" | ">" | ">=" | "=" | "!=";
export type Round = "down" | "up" | "nearest";
export type Order = "given" | "up" | "down";

/** A formula. `field` is an index into `Plan.fields`. */
export type Expr =
  | { kind: "const"; value: bigint }
  | { kind: "item" }
  | { kind: "field" | "sum" | "count" | "smallest" | "largest"; field: number }
  | { kind: "+" | "-" | "*" | "/" | "min" | "max"; left: Expr; right: Expr }
  | { kind: "floor" | "ceil"; of: Expr };

export interface Spec {
  min: bigint;
  max: bigint;
  /** Lists only. */
  items?: { min: number; max: number };
}
export interface Field extends Spec {
  name: string;
}
export interface Condition {
  op: Op;
  left: Expr;
  right: Expr;
}
export interface Rule {
  when: Condition[];
  then: Expr;
}
export type Answer =
  | { kind: "number"; rules: Rule[]; otherwise: Expr; round: Round }
  | {
      kind: "list";
      from: number;
      keep: { op: Op; than: Expr }[];
      change?: { to: Expr; round: Round };
      unique: boolean;
      order: Order;
      first?: Expr;
    }
  | { kind: "split"; total: number; weights: number };

/** Narrows some fields for one case. The others stay random. */
export type Case = { field: number; spec: Spec }[];

export interface Plan {
  /** The client's own words. Shown to solvers, never tested. */
  about: string;
  fields: Field[];
  answerName: string;
  answer: Answer;
  cases: Case[];
}

/** One input or answer: a number, or a list of numbers. */
export type Value = bigint | bigint[];

/** What the form holds: text as typed, before anything is checked. */
export interface Draft {
  about: string;
  fields: {
    name: string;
    kind: "number" | "list";
    min: string;
    max: string;
    minItems: string;
    maxItems: string;
  }[];
  answerName: string;
  answer: "number" | "list" | "split";
  /** Empty until the client chooses; needed once a formula divides. */
  round: Round | "";
  number: {
    rules: { when: { left: string; op: Op; right: string }[]; then: string }[];
    otherwise: string;
  };
  list: {
    from: string;
    keep: { op: Op; than: string }[];
    change: string;
    unique: boolean;
    order: Order;
    first: string;
  };
  split: { total: string; weights: string };
}

/** A problem the client can fix. `where` names the form part, e.g. "fields.0.min". */
export interface Problem {
  where: string;
  text: string;
}
