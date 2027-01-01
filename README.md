# Greenlight

Greenlight is a code bounty on Stellar that pays when the code passes its tests. Nobody reviews the work and nobody can block the payment. One transaction checks a zero-knowledge proof, pays the developer and hands the code to the client.

[Try it on testnet](https://greenlight-stellar.vercel.app) · [Check it on-chain](#check-it-on-chain) · [How to run](#how-to-run) · [Limits](#limits)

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

1. The client locks a reward next to an acceptance suite. The suite is a WebAssembly module with two jobs: `generate` makes a test input, and `check` judges an answer.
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

## Solve a bounty

You can do the same steps in the [web app](https://greenlight-stellar.vercel.app). From the command line:

```sh
cargo install --path prover/cli              # the prover, as `greenlight`
greenlight test suite.wasm solution.wasm     # native run on 20 random seeds
cd app && npm ci
npm run agent -- solve 0 ../solution.wasm --wrap-url http://localhost:4021
```

`solve` downloads the suite, tests the code, commits, proves, pays for the wrap and claims. Without `GREENLIGHT_SECRET` it creates a testnet wallet through Friendbot. `npm run agent -- post` and `open` cover the client's side.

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
| Agent and wrap service | `cd app && npm test` |
| Browser, against testnet | `cd app && npx playwright test` |

## Check it on-chain

TXTABLE

## What makes it hard to cheat

| Attempt | Why it fails |
| --- | --- |
| Hard-code the answers | The seed is drawn after the commitment |
| Claim with somebody else's proof | The seed belongs to one developer and one bounty |
| Deliver different code from the code that passed | The guest seals the same bytes it tested, and the contract hashes the sealed blob |
| Return a huge output to overwrite the suite's memory | The host never writes past the buffer the suite declares |
| Loop forever | Each case has a fuel limit, which is part of the proof |
| Change the rules after posting | The contract has no admin, no upgrade and no way to edit a bounty |

## Limits

- **Unaudited.** The contracts, the guest and the [verifier](https://github.com/NethermindEth/stellar-risc0-verifier) have had no external audit.
- **The suite is the whole agreement.** Code that passes a weak suite gets paid. Try wrong answers before you post.
- **Retries.** A developer can commit again and get a new seed. Code that fails one case in ten passes 16 cases about one time in five, so use more cases, and make `generate` produce the edge cases every time, as the examples do.
- **The first valid claim wins.** Other developers who were proving at the same time get nothing.
- **Pure functions only.** No network, clock or files. Code is limited to 16 KB and suites to 32 KB.
- **Proving is slow without a GPU.** PROVETIME
- **Losing the `.key` file means losing the code**, even though the reward has been paid.
- There is no public wrap service yet. You run it yourself, or use the workflow.

## Repository

| Path | What it holds |
| --- | --- |
| [`crates/core`](crates/core) | Suite runner, sealed delivery and proof statement, shared by the prover, the agent and the browser |
| [`prover`](prover) | zkVM guest, its reproducible binary, and the `greenlight` CLI |
| [`contracts/bounty`](contracts/bounty) | The Soroban contract |
| [`contracts/verifier`](contracts/verifier) | Nethermind's verifier, built by [`scripts/build-verifier.sh`](scripts/build-verifier.sh) |
| [`app`](app) | Web app, agent and wrap service |
| [`examples`](examples) | Two suites with solutions |

The [`guest` workflow](.github/workflows/guest.yml) rebuilds the guest in RISC Zero's Docker image and compares it with the committed binary, so the image ID in the contract can be traced to this source.

## Background

The question comes from Bloody-Roar, a university capstone about a freelance bounty marketplace on Base with an escrow contract and a human arbiter. Greenlight is a new codebase, started on 1 January 2027 during Stellar Hacks: Full Orbit. It reuses no code from that project.

MIT licensed. Built with RISC Zero, Nethermind's Stellar verifier, [wasmi](https://github.com/wasmi-labs/wasmi) and the x402 packages.
