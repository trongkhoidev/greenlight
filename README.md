# Greenlight

Greenlight is a code bounty on Stellar that pays when the code passes its tests. Nobody reviews the work and nobody can block the payment. One transaction checks a zero-knowledge proof, pays the developer and hands the code to the client.

[Try it on testnet](https://greenlight-stellar.vercel.app) · [Watch the demo, 2 min](https://greenlight-stellar.vercel.app/demo.mp4) · [Check it on-chain](#check-it-on-chain) · [How to run](#how-to-run) · [Limits](#limits)

![Greenlight home page after running a buggy solution: case 1 passes, case 2 fails](docs/home.png)

## Who it is for

Teams that buy small, testable pieces of code from people they do not know, and the developers who write them. Payout maths, parsers, encoders, sorting and packing routines all fit: you can say exactly what a right answer looks like before anyone writes the code.

These jobs stall on one question: who goes first? If the client pays first, the code may never arrive. If the developer sends the code first, the money may never arrive. Escrow sites answer with an arbiter, who takes a fee and has to read the code. Greenlight replaces the arbiter with the tests.

## How it works

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Stellar contract
    participant D as Developer
    participant W as Wrap service
    C->>S: post(suite, reward, client key)
    D->>S: commit(hash of the code)
    S-->>D: random seed for the test cases
    D->>D: prove that the code passes, seal it to the client key
    D->>W: receipt, paid over x402
    W-->>D: 260-byte seal
    D->>S: claim(sealed code, seal)
    S->>S: verify the proof
    S-->>D: reward
    S-->>C: sealed code, which only the client can open
```

1. The client locks a reward next to an acceptance suite. The suite is a WebAssembly module with two jobs: `generate` makes a test input, and `check` judges an answer. Clients who do not write code [describe the rule in a form](#post-a-bounty-without-writing-code), and the app turns it into a suite.
2. The developer commits to a hash of their code. Only then does the contract draw the seed that `generate` uses, so the answers cannot be hard-coded.
3. The developer's machine runs the suite inside the [RISC Zero](https://risczero.com) zkVM. The proof says: *the code behind this commitment passes every case for this seed, within the fuel limit, and this sealed blob opens to that same code for this client.*
4. The contract rebuilds that statement from its own storage, verifies the proof, pays the reward and stores the sealed code. If nobody claims in time, the client gets the reward back.

Payment and delivery happen in the same call. A developer cannot be paid without delivering, and a client cannot receive the code without paying.

### What is public

| Public on Stellar | Never leaves the developer or the client |
| --- | --- |
| The suite, reward, deadline and both addresses | The code |
| A salted hash of the code, the seed and the sealed code | The client's key that opens it |
| The fact that the code passes | How much fuel it used, or anything else about how it works |

## Post a bounty without writing code

[Post a bounty](https://greenlight-stellar.vercel.app/#/post) asks four things:

1. **What goes in and what comes out.** Whole numbers or lists of them, with the smallest and largest value of each.
2. **The rule.** For example: when `order total` is at least 5000 the fee is 0, otherwise `500 + weight * 20`. An answer can also be a cleaned-up list, or a total shared fairly by weights.
3. **Are these tests right?** The page shows real test cases with their answers, including both sides of every limit it finds, and asks the client to confirm them. Then it runs the finished suite in the browser against wrong solutions, such as one that ignores a rule or rounds the other way, and shows which ones were caught.
4. **The reward.**

No code is generated. One prebuilt module holds the rule as data, so the bounty page can read the rule back from the bytes on Stellar and check that the rest is the published module. Solvers see the rule in words, the byte format with a worked example, and a Rust file to start from. At least 8 cases in every guided bounty are fully random and drawn after the commitment.

The rule is public and says how to reach the answer, so a guided bounty buys a finished program and not a secret method. Our own reference module can claim it too, so keep the reward small. Text, dates and fractions as inputs are not supported. [`docs/guided-suites.md`](docs/guided-suites.md) has the format, the trust argument and its limits. A suite you wrote yourself can still be uploaded under "Advanced".

## Solve a bounty

You can do the same steps in the [web app](https://greenlight-stellar.vercel.app). From the command line:

```sh
cargo install --path prover/cli              # the prover, as `greenlight`
greenlight test suite.wasm solution.wasm     # native run on 20 random seeds
cd app && npm ci
npm run agent -- solve 0 ../solution.wasm --wrap-url http://localhost:4021
```

`solve` downloads the suite, tests the code, commits, proves, pays for the wrap and claims. Without `GREENLIGHT_SECRET` it creates a testnet wallet through Friendbot. `npm run agent -- post` and `open` cover the client's side. If a run stops after proving, `npm run agent -- claim` finishes it from the saved files.

### Write a suite or a solution

Any language that compiles to WebAssembly without imports will do. Results are an `i64` that packs `address << 32 | length`.

| Module | Exports |
| --- | --- |
| both | `memory`, and `buffer() -> i64`: where the host may write, and how much fits |
| suite | `generate(case: i32) -> i64` with the 32-byte seed in the buffer |
| suite | `check(input_len: i32, output_len: i32) -> i32` with the input, then the output, in the buffer. 1 accepts |
| solution | `solve(input_len: i32) -> i64` with the input in the buffer |

[`examples/payout-split`](examples/payout-split) has a suite, a correct solution and the usual wrong one, which rounds every share down and loses a few stroops.

### The wrap service

A RISC Zero receipt is about 220 KB, too large to verify on Stellar. Wrapping turns it into a 260-byte Groth16 seal, but that step needs an x86-64 machine with Docker, which rules out most laptops sold by Apple. [`app/agent/wrap-server.ts`](app/agent/wrap-server.ts) sells it for 0.5 testnet XLM per call over [x402](https://developers.stellar.org/docs/build/agentic-payments/x402).

The service sees the receipt and nothing else, so a developer does not have to trust it with the code. It checks the receipt before asking for money, and a failed wrap is not charged.

```sh
cd app && PAY_TO=G... npm run wrap-server
```

## How to run

You need Node 22.18 or later. The app talks to the testnet contract, so there is nothing to deploy and no environment variable to set.

```sh
git clone https://github.com/trongkhoidev/greenlight && cd greenlight/app
npm ci && npm run build && npm run preview
```

Open http://localhost:4173, run both answers on the home page, then connect a test wallet and post a bounty.

To run the whole flow with a real proof, fork the repository and start the [`solve` workflow](.github/workflows/solve.yml) with the ID of an open bounty. It uses a free GitHub runner. On your own x86-64 Linux machine with Docker and the [RISC Zero tools](https://dev.risczero.com/api/zkvm/install), run `rzup install risc0-groth16`, then follow [Solve a bounty](#solve-a-bounty).

| Tests | Command |
| --- | --- |
| Suite runner, hostile modules, sealed delivery | `cd crates/core && cargo test` |
| Contract, including a real proof against the real verifier | `cd contracts && cargo test` |
| Engine of the guided suites | `cd examples && cargo test -p guided-engine` |
| Agent, wrap service and guided plans | `cd app && npm test` |
| Browser, against testnet | `cd app && npx playwright test` |

## Check it on-chain

Everything below is on Stellar testnet.

| Contract | Address |
| --- | --- |
| Bounty | [`CBYLHAIYPCWATW6ARUZ2MG6IAFH6JPXGCJURO2S2TD7QQ36Y6JJMOCTA`](https://stellar.expert/explorer/testnet/contract/CBYLHAIYPCWATW6ARUZ2MG6IAFH6JPXGCJURO2S2TD7QQ36Y6JJMOCTA) |
| RISC Zero verifier | [`CACULKH6WEWEOAVHPWP3VFEHCMXSXSKHGGP62JY6ZX6H2SOVZFBU5Q3K`](https://stellar.expert/explorer/testnet/contract/CACULKH6WEWEOAVHPWP3VFEHCMXSXSKHGGP62JY6ZX6H2SOVZFBU5Q3K) |

Three bounties went through the whole flow with real proofs. Bounty 0, the payout split:

| Step | Transaction |
| --- | --- |
| The client locks 25 XLM | [a9a76792](https://stellar.expert/explorer/testnet/tx/a9a76792ba2d4c33b9e5b8f6c5bdde10fab371535ef82be0b328a0d32a53947f) |
| The developer commits and gets a seed | [97ad0942](https://stellar.expert/explorer/testnet/tx/97ad0942e1af93e2fcebfeaa7badb97cd21a5ad8a15138531c476b1f75b5e28a) |
| The developer pays 0.5 XLM for the wrap over x402 | [9754078c](https://stellar.expert/explorer/testnet/tx/9754078c0b6228c1a8053f3685fdda03427e0dcf2c8ee5fc48f9fe95fc2420e9) |
| The contract verifies the proof, pays 25 XLM and stores the sealed code | [dabfb818](https://stellar.expert/explorer/testnet/tx/dabfb8183c0cea6b234b68ec7f845c74edb62ed74006f4d17647481c39076109) |

The proof was made in [one workflow run](https://github.com/trongkhoidev/greenlight/actions/runs/53091217462), which then hit a five-minute timeout while it waited for the wrap. [A second run](https://github.com/trongkhoidev/greenlight/actions/runs/53097795024) picked up the same proof, paid for the wrap and claimed. The timeout is fixed. The client's key opened the delivery to the same bytes as `examples/wasm/payout_split_solution.wasm`.

Bounty 1, sorting inside a fuel limit, went from commit to claim in [a single run](https://github.com/trongkhoidev/greenlight/actions/runs/53091220980): [commit](https://stellar.expert/explorer/testnet/tx/982ec48195eed23f712f2332a1d766566ae0c98d758ff68a02b1f4308df06c66), [x402 payment](https://stellar.expert/explorer/testnet/tx/211051b5417b8305ceb98dd0167a167b754f592b79ce0cc56fa94e55790d3046), [claim of 40 XLM](https://stellar.expert/explorer/testnet/tx/70026475b41b5dd4d4e5ccca5235357045cc747d77a478c93f62a4fd9d567a53).

Bounty 10 uses a guided suite: the form's own delivery fee example, built by the same code the form runs and posted from the command line: [lock 30 XLM](https://stellar.expert/explorer/testnet/tx/9278eefef3f13362fdff61eac3767c9888a71bb71a08c82d681690f014c710d7), [commit](https://stellar.expert/explorer/testnet/tx/4f677cf954fb7f6ceeacba9a230ea262d9f09318b68f28b5f8305e2d9669e3cd), [x402 payment](https://stellar.expert/explorer/testnet/tx/cf88441724b08a4e71881e1613f274c0893fe930ef5be559b9dde01ed5f93e65), [claim](https://stellar.expert/explorer/testnet/tx/fd4606f62e39d47a15a30ec0b04bd8d868d7c9ecf0344a3e923ff6c2371d18ef), in [one run](https://github.com/trongkhoidev/greenlight/actions/runs/53137032586). The solution is [hand-written](examples/delivery-fee/solution), not the reference module. The client's key opened the delivery to the same bytes as `examples/wasm/delivery_fee_solution.wasm`. [Bounty 12](https://greenlight-stellar.vercel.app/#/bounty/12) was posted through the form itself, as the demo video shows, and is still open.

We played both sides of all three bounties, with our own example suites and solutions.

## What makes it hard to cheat

| Attempt | Why it fails |
| --- | --- |
| Hard-code the answers | The seed is drawn after the commitment |
| Claim with somebody else's proof | The seed belongs to one developer and one bounty |
| Deliver different code from the code that passed | The guest seals the same bytes it tested, and the contract hashes the sealed blob |
| Return a huge output to overwrite the suite's memory | The host never writes past the buffer the suite declares |
| Loop forever | Each case has a fuel limit, which is part of the proof |
| Change the rules after posting | The contract has no admin, no upgrade and no way to edit a bounty |

### The verifier runs RISC Zero 3.2.0 parameters

RISC Zero 3.2.0 [fixed three bugs](https://github.com/risc0/risc0/releases/tag/v3.2.0), each of which let a prover forge a receipt. A verifier that holds older parameters still accepts those forgeries. The commit of Nethermind's verifier that we build from ships the 3.0.0 parameters, so Greenlight deploys its own copy with the 3.2.0 ones in [`parameters.json`](contracts/verifier/parameters.json). The contract reports the selector `2f34b762`, which is the one RISC Zero published for that release.

## Limits

- **Unaudited.** The contracts, the guest and the [verifier](https://github.com/NethermindEth/stellar-risc0-verifier) have had no external audit.
- **The suite is the whole agreement.** Code that passes a weak suite gets paid. Try wrong answers before you post.
- **Retries.** A developer can commit again and get a new seed. Code that fails one case in ten passes 16 cases about one time in five, so use more cases, and make `generate` produce the edge cases every time, as the examples do.
- **The first valid claim wins.** Other developers who were proving at the same time get nothing.
- **Guided evidence is a sample.** The form shows that the tests catch the listed mistakes, not every mistake. It tries each one on 20 random seeds.
- **Pure functions only.** No network, clock or files. Code is limited to 16 KB and suites to 32 KB.
- **Proving is slow without a GPU.** On free GitHub runners the payout split took between 35 and 56 minutes to prove, the delivery fee took 67, the sort took 84, and the wrap between 3 and more than 5.
- **Losing the `.key` file means losing the code**, even though the reward has been paid.
- There is no public wrap service yet. You run it yourself, or use the workflow.

## Repository

| Path | What it holds |
| --- | --- |
| [`crates/core`](crates/core) | Suite runner, sealed delivery and proof statement, shared by the prover, the agent and the browser |
| [`prover`](prover) | zkVM guest, its reproducible binary, and the `greenlight` CLI |
| [`contracts/bounty`](contracts/bounty) | The Soroban contract |
| [`contracts/verifier`](contracts/verifier) | Nethermind's verifier with the RISC Zero 3.2.0 parameters, built by [`scripts/build-verifier.sh`](scripts/build-verifier.sh) |
| [`app`](app) | Web app, agent and wrap service |
| [`examples`](examples) | Two suites with solutions, and the [engine](examples/guided) behind the guided form |

The [`guest` workflow](.github/workflows/guest.yml) rebuilds the guest in RISC Zero's Docker image and compares it with the committed binary, so the image ID in the contract can be traced to this source.

## Background

The question comes from Bloody-Roar, a university capstone about a freelance bounty marketplace on Base with an escrow contract and a human arbiter. Greenlight is a new codebase, started on 1 January 2027 during Stellar Hacks: Full Orbit. It reuses no code from that project. The guided form borrows a method from its test generator, written again from scratch: derive a coverage plan from the rule, let fixed code accept or refuse it, ask the client about anything the rule does not settle, and run every test before publishing it.

MIT licensed. Built with RISC Zero, Nethermind's Stellar verifier, [wasmi](https://github.com/wasmi-labs/wasmi) and the x402 packages.
