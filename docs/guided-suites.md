# Guided suites

A guided suite lets somebody who writes no code post a bounty. They describe the inputs, the rule and the answer in a form. The result is an ordinary Greenlight suite: a WebAssembly module under 32 KiB with no imports, which the contract stores and the zkVM runs like any other.

## Design

There is one prebuilt module, [`guided_suite.wasm`](../examples/wasm/guided_suite.wasm), built from [`examples/guided`](../examples/guided). Its data holds an empty slot of 4,096 bytes. The browser writes the client's plan into the slot and changes nothing else. No code is generated.

- `generate` reads the plan and draws inputs from the contract's seed.
- `check` works out the right answer from the plan and compares.

A second module, `guided_solution.wasm`, has the same slot and answers by following the plan in it. With the client's own plan it is the reference answer. With a plan that was changed on purpose it is wrong code. The app uses it only in the browser, for evidence and previews.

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

1. **Coverage plan.** Code derives up to 32 special cases from the rule: the smallest and largest inputs, each rule in use, both sides of each limit, results that round differently, and empty, single, repeated and full lists.
2. **Deterministic review.** Code accepts or refuses the plan. It refuses unknown names, a division that can hit zero, numbers too large to be exact, an unused input, a rule that a search finds no input for, and a plan without enough random cases.
3. **Nothing is guessed.** What does not follow from the rule is asked. A formula that divides needs a rounding choice, and the client has to confirm the answers of the special cases before going on.
4. **Proven by running.** Each check is shown to work by running the finished suite, with the runner the prover uses, against wrong solutions.

## Random cases are required

A plan with only fixed examples is refused. Anybody can read the suite, so fixed examples can be answered from a list. At least 8 cases in every guided bounty draw all inputs at random after the solver has committed. Special cases keep every input random that the special case does not need to fix. One of the wrong solutions in the evidence is code that memorised an earlier run.

## Why a solver can trust it

The bounty page reads the suite from Stellar, not from the client. It compares every byte outside the slot with the module that ships with the app, decodes the plan, reviews it again, encodes it again and requires the same bytes. Then it shows the rule in words. A module that is not exactly the published one with a readable plan is shown as a custom suite. A plan that fails the review is shown with a warning.

The published `guided_suite.wasm`, with an empty slot, has the SHA-256 `1734cc2aef3ff07a54bd13375baf70138c1b62eaa70364982e3bca2e97319ad5`.

## Limits

- **The rule is public, and so is code that follows it.** Anybody can put the plan into `guided_solution.wasm`, which is 8 KB, prove it and claim the reward without writing code. The client still receives a program that gives the right answers, but the work they pay for is small. The form tells them to set the reward with that in mind. A job whose method is the valuable part needs a suite of your own that checks answers without containing them.
- **The evidence covers the listed wrong solutions and no others.** Each one runs on 20 random seeds. A solution marked as not caught may also be one that gives the right answers.
- **Some limits have no exact case.** A limit on `sum(...)` of a list may be missed by a few, because the search only tries lists of one repeated value. The evidence then shows the wrong solution as not caught.
- **The search can refuse a rule that very few inputs reach.** The client has to write it in a simpler way.
- **Fixed edge values can be special-cased.** When a limit depends on several inputs, its cases fix all of them, and anybody can read them.
- **A small range can be answered from a list.** If an input only goes from 1 to 3, a table of three answers is correct code.
- **The client's description is not tested.** Only the rule is. The page says so.
- **The solver delivers a WebAssembly module**, not source code.
- **Proving costs more than for a hand-written suite.** With 16 cases the four examples in the form, answered by the reference module, took 7 to 9 million zkVM cycles in the executor. The payout split example takes 4 million and the sort example 14 million.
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
