# Guided suites

A guided suite lets somebody who writes no code post a bounty. They describe the inputs, the rule and the answer in a form. The result is an ordinary Greenlight suite: a WebAssembly module under 32 KiB with no imports, which the contract stores and the zkVM runs like any other.

## Design

There is one prebuilt module, [`guided_suite.wasm`](../examples/wasm/guided_suite.wasm), built from [`examples/guided`](../examples/guided). Its data holds an empty slot of 4,096 bytes. The browser writes the client's plan into the slot and changes nothing else. No code is generated.

- `generate` reads the plan and draws inputs from the contract's seed.
- `check` works out the right answer from the plan and compares.

A second module, `guided_solution.wasm`, has the same slot and answers by following the plan in it. With the client's own plan it is the reference answer. With a plan that was changed on purpose it is wrong code. It is used only in the browser, for evidence and previews, and never goes on-chain.

## What a plan can say

Inputs: 1 to 6 whole numbers or lists of whole numbers, each with a smallest and largest value. One of three kinds of answer:

| Kind | Meaning | How it is checked |
| --- | --- | --- |
| A number | Up to 6 rules, "when A and B, the answer is F", then "otherwise F" | Exact match |
| A list | Made from one input list: keep some items, change each one, remove repeats, sort, take the first N | Exact match |
| A fair split | Share a total by weights | Shares add up to the total and each is less than one unit from its exact share |

Formulas use `+ - * /`, brackets, `%`, `min`, `max`, `rounddown`, `roundup`, and `sum`, `count`, `smallest`, `largest` of a list. Arithmetic is exact: the answer is rounded once, at the end, in the direction the client chose.

Text, dates, decimals in the inputs and anything that needs the internet do not fit. Those need a suite of your own, which stays available as an advanced option.

## Method

The steps come from the test generator of the Bloody-Roar capstone, written again here without its code:

1. **Coverage plan.** Code derives the special cases from the rule: the smallest and largest inputs, each rule in use, both sides of each limit, and empty, single, repeated and full lists.
2. **Deterministic review.** Code accepts or refuses the plan. It refuses unknown names, a division that can hit zero, numbers too large to be exact, a rule nothing can reach, and a plan without enough random cases.
3. **Nothing is guessed.** What does not follow from the rule is asked. A formula that divides needs a rounding choice, and the client confirms the answers at every limit.
4. **Proven by running.** Each check is shown to work by running the finished suite, with the runner the prover uses, against wrong solutions.

## Random cases are required

A plan with only fixed examples is refused. Anybody can read the suite, so fixed examples can be answered from a list. At least 8 cases in every guided bounty draw all inputs at random after the solver has committed. Special cases keep every input random that the special case does not need to fix. One of the wrong solutions in the evidence is code that memorised an earlier run.

## Why a solver can trust it

The bounty page reads the suite from Stellar, not from the client. It compares every byte outside the slot with the module that ships with the app, decodes the plan, reviews it again, encodes it again and requires the same bytes. Then it shows the rule in words. A module that fails any of these is shown as a custom suite.

## Limits

- **The rule is public.** For a number or a list, the plan says how to work out the answer, so the client pays for working code and not for a secret method. Set the reward with that in mind.
- **The evidence covers the wrong solutions listed, and no others.** It is a sample of random seeds. A wrong solution that passes may also be one that gives the right answers.
- **Fixed edge values can be special-cased.** When a limit depends on several inputs, its cases fix all of them, and anybody can read them.
- **The client's description is not tested.** Only the rule is. The page says so.
- **The solver delivers a WebAssembly module**, not source code.
- Unaudited, like the rest of Greenlight.

## Format

The slot starts with the 8 bytes `GLPLAN01`, then the length of the plan as a `u16` LE, the plan, and zeros. Integers are LEB128; `z` marks zigzag for signed ones. `*n` means a count followed by that many entries.

```
plan     = field*n answer case*n text
field    = kind:u8 spec                   kind 0 number, 1 list
spec     = min:z max:z [minItems maxItems]   the last two for lists only
answer   = 0 round:u8 rule*n expr         rules in order, then "otherwise"
         | 1 list:u8 keep*n change:flag[expr round:u8] unique:u8 order:u8 first:flag[expr]
         | 2 total:u8 weights:u8
rule     = condition*n expr
condition= op:u8 expr expr                0 <  1 <=  2 >  3 >=  4 =  5 not equal
keep     = op:u8 expr                     compares the item with expr
case     = (field:u8 spec)*n              narrows the named fields, in rising order
text     = about name-of-field(each) name-of-answer    each: length, UTF-8
expr     = postfix opcodes, ended by 0
```

| Opcode | Meaning | Opcode | Meaning |
| --- | --- | --- | --- |
| `1 z` | constant | `10` `11` | add, subtract |
| `2 f` | number field `f` | `12` `13` | multiply, divide |
| `3 f` | sum of list `f` | `14` `15` | min, max of two |
| `4 f` | count | `16` `17` | round down, round up |
| `5 f` `6 f` | smallest, largest | `7` | the item, in `change` only |

Opcodes are in decimal. `round` is 0 down, 1 up, 2 nearest with halves up. `order` is 0 as given, 1 low to high, 2 high to low. `smallest` and `largest` need a list that cannot be empty.

Case `i` uses plan case `i` when there is one. Every later case draws each field from its full range. Values come from SplitMix64 over the seed and the case number, in field order: for a list, its length, then its items.

Inputs and answers are 64-bit little-endian signed integers. A list is its number of items, then the items. Inputs follow each other in the order of the plan.
