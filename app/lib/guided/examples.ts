import type { Draft } from "./types";

const number = (name: string, min: string, max: string): Draft["fields"][number] => ({
  name,
  kind: "number",
  min,
  max,
  minItems: "0",
  maxItems: "20",
});
const list = (name: string, min: string, max: string, minItems = "0"): Draft["fields"][number] => ({
  ...number(name, min, max),
  kind: "list",
  minItems,
});

export const BLANK: Draft = {
  about: "",
  fields: [number("", "0", "1000")],
  answerName: "",
  answer: "number",
  round: "",
  number: { rules: [], otherwise: "" },
  list: { from: "", keep: [], change: "", unique: false, order: "given", first: "" },
  split: { total: "", weights: "" },
};

/** Starting points that a client edits. Each one passes the review as it is. */
export const EXAMPLES: { id: string; name: string; title: string; draft: Draft }[] = [
  {
    id: "fee",
    name: "Delivery fee",
    title: "Work out a delivery fee",
    draft: {
      ...BLANK,
      about:
        "Work out the delivery fee of an order in our shop. All amounts are in cents, the weight is in kilograms.",
      fields: [number("order total", "0", "100000"), number("weight", "1", "30")],
      answerName: "delivery fee",
      number: {
        rules: [{ when: [{ left: "order total", op: ">=", right: "5000" }], then: "0" }],
        otherwise: "500 + weight * 20",
      },
    },
  },
  {
    id: "discount",
    name: "Bulk discount",
    title: "Price an order with a bulk discount",
    draft: {
      ...BLANK,
      about:
        "Price an order in cents. From 10 pieces on, the whole order is 10% cheaper. Fractions of a cent are dropped.",
      fields: [number("unit price", "1", "50000"), number("quantity", "1", "100")],
      answerName: "order price",
      round: "down",
      number: {
        rules: [
          {
            when: [{ left: "quantity", op: ">=", right: "10" }],
            then: "unit price * quantity * 90%",
          },
        ],
        otherwise: "unit price * quantity",
      },
    },
  },
  {
    id: "list",
    name: "Clean up a list",
    title: "Clean up and sort a list of readings",
    draft: {
      ...BLANK,
      about: "Drop readings below zero, remove repeats and sort what is left.",
      fields: [list("readings", "-100", "1000")],
      answerName: "clean readings",
      answer: "list",
      list: {
        ...BLANK.list,
        from: "readings",
        keep: [{ op: ">=", than: "0" }],
        unique: true,
        order: "up",
      },
    },
  },
  {
    id: "split",
    name: "Fair split",
    title: "Split a payment without losing a cent",
    draft: {
      ...BLANK,
      about: "Share a payment between people by weight. Every cent must go to somebody.",
      fields: [number("payment", "0", "10000000"), list("weights", "1", "1000", "1")],
      answerName: "shares",
      answer: "split",
      split: { total: "payment", weights: "weights" },
    },
  },
];
