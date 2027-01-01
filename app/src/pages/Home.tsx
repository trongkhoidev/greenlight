import { useState } from "react";
import { fromStroops, listBounties, randomBytes, type BountyView } from "../../lib/greenlight";
import { core } from "../core";
import { load, SOLUTIONS, SUITES } from "../examples";
import { Button, Cases, isExpired, Notice, StatusTag, timeLeft, useAction, useLoad } from "../ui";
import { useSession } from "../wallet";

const CASES = 16;
const FUEL = 1_000_000n;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the payout-split suite in this tab, with the code that the prover uses. */
function LiveRun() {
  const [result, setResult] = useState<{ passed: number; failed?: number; seed: string }>();
  const { busy, error, run } = useAction();

  const start = (id: string) =>
    run(async () => {
      const seed = randomBytes();
      const shown = seed.toString("hex");
      setResult({ passed: 0, seed: shown });
      const [wasm, suite, solution] = await Promise.all([
        core(),
        load(SUITES[0].url),
        load(SOLUTIONS.find((option) => option.id === id)!.url),
      ]);
      let failed: number | undefined;
      try {
        wasm.runSuite(suite, solution, seed, CASES, FUEL);
      } catch (reason) {
        const match = String(reason).match(/Case (\d+)/);
        if (!match) throw reason;
        failed = Number(match[1]) - 1;
      }
      const passed = failed ?? CASES;
      const step = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 35;
      for (let n = 1; step && n <= passed; n++) {
        setResult({ passed: n, seed: shown });
        await pause(step);
      }
      setResult({ passed, failed, seed: shown });
    });

  const done = result && !busy;
  return (
    <section className="panel live" aria-labelledby="live-title">
      <h2 id="live-title">Split 10 XLM three ways. Where does the last stroop go?</h2>
      <p className="muted">
        Run both answers against a real acceptance suite. Every run draws new cases.
      </p>
      <Cases total={CASES} passed={result?.passed ?? 0} failed={result?.failed} />
      <p className="verdict" aria-live="polite">
        {!done && "No run yet"}
        {done && result.failed === undefined && (
          <strong className="good-text">All {CASES} cases pass. This one can be paid.</strong>
        )}
        {done && result.failed !== undefined && (
          <strong className="bad-text">
            Case {result.failed + 1} fails. No proof exists for this code.
          </strong>
        )}
      </p>
      <p className="seed mono">
        {result ? `seed ${result.seed.slice(0, 24)}…` : "seed: drawn when you run"}
      </p>
      <div className="row">
        <Button busy={busy} onClick={() => start("split")}>
          Run the correct code
        </Button>
        <Button kind="quiet" busy={busy} onClick={() => start("wrong")}>
          Run the buggy code
        </Button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </section>
  );
}

function BountyRow({ bounty }: { bounty: BountyView }) {
  const { terms, status, id } = bounty;
  return (
    <li>
      <a className="bounty" href={`#/bounty/${id}`}>
        <span className="bounty-title">
          <span className="muted mono">#{id}</span> {terms.title}
        </span>
        <span className="muted">
          {terms.cases} cases, {terms.fuel_per_case.toLocaleString("en")} fuel
        </span>
        <span className="muted">{status === 0 ? timeLeft(terms.deadline) : ""}</span>
        <StatusTag status={status} expired={isExpired(terms.deadline)} />
        <Reward bounty={bounty} />
      </a>
    </li>
  );
}

export function Reward({ bounty }: { bounty: BountyView }) {
  const { network } = useSession();
  const unit = bounty.terms.token === network.xlm ? "XLM" : "units of another token";
  return (
    <strong className="reward">
      {fromStroops(bounty.terms.reward)} {unit}
    </strong>
  );
}

const STEPS = [
  [
    "Lock the reward with its tests",
    "The client posts a WebAssembly suite: one function makes test inputs, another judges the answers.",
  ],
  [
    "Commit, then get a seed",
    "The solver publishes a hash of their code. Only then does the contract draw the seed that generates the cases.",
  ],
  [
    "Prove it on your machine",
    "A zero-knowledge proof says the committed code passes, and that the sealed copy opens to that same code.",
  ],
  [
    "Paid and delivered together",
    "Stellar checks the proof, pays the solver and stores the sealed code, which only the client can open.",
  ],
];

export function HomePage() {
  const { client } = useSession();
  const { data, error, reload } = useLoad(() => listBounties(client), [client]);
  return (
    <>
      <section className="hero">
        <div>
          <h1>Code bounties that pay when the code passes</h1>
          <p className="lead">
            Who goes first, the client or the developer? Here, neither. Tests decide the bounty, a
            zero-knowledge proof shows the code passes them, and one Stellar transaction swaps the
            reward for the code.
          </p>
          <div className="row">
            <a className="button primary" href="#/post">
              Post a bounty
            </a>
            <a
              className="button quiet"
              href="https://github.com/trongkhoidev/greenlight#solve-a-bounty"
            >
              Solve one from the command line
            </a>
          </div>
        </div>
        <LiveRun />
      </section>

      <section aria-labelledby="list-title">
        <h2 id="list-title">Bounties</h2>
        {error && (
          <Notice tone="bad">
            {error}{" "}
            <Button kind="quiet" onClick={reload}>
              Try again
            </Button>
          </Notice>
        )}
        {!data && !error && (
          <div className="skeleton" role="status">
            <span className="sr-only">Loading bounties</span>
          </div>
        )}
        {data?.length === 0 && (
          <Notice>
            No bounties yet. <a href="#/post">Post the first one</a>.
          </Notice>
        )}
        {data && data.length > 0 && (
          <ul className="bounties">
            {data.map((bounty) => (
              <BountyRow key={bounty.id} bounty={bounty} />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="how-title">
        <h2 id="how-title">How a bounty gets paid</h2>
        <ol className="steps">
          {STEPS.map(([title, text]) => (
            <li key={title}>
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="see-title">
        <h2 id="see-title">Who can see what</h2>
        <div className="split">
          <div className="panel">
            <h3>Public on Stellar</h3>
            <p>
              The suite, the reward, the deadline, both addresses, the seed, a hash of the code and
              the sealed code.
            </p>
          </div>
          <div className="panel">
            <h3>Only the client, after paying</h3>
            <p>
              The solution. The proof, the network and the service that compresses proofs never see
              it.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
