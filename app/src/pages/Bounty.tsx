import { Buffer } from "buffer";
import { useState } from "react";
import {
  fromHex,
  getBounty,
  hex,
  makeJob,
  randomBytes,
  send,
  Status,
  type BountyView,
} from "../../lib/greenlight";
import { core } from "../core";
import { load, SOLUTIONS } from "../examples";
import { download, loadAttempt, loadClientSecret, saveAttempt } from "../store";
import {
  Button,
  Cases,
  Explorer,
  isExpired,
  ModulePicker,
  Notice,
  readFile,
  StatusTag,
  timeLeft,
  useAction,
  useLoad,
} from "../ui";
import { useSession } from "../wallet";
import { Reward } from "./Home";

export function BountyPage({ id }: { id: number }) {
  const { client, signer } = useSession();
  const { data, error, reload } = useLoad(async () => {
    const [bounty, suite, attempt] = await Promise.all([
      getBounty(client, id),
      client.suite({ id }).then((tx) => tx.result ?? undefined),
      signer && client.attempt({ id, solver: signer.address }).then((tx) => tx.result ?? undefined),
    ]);
    return { bounty, suite, attempt };
  }, [client, id, signer]);

  if (error)
    return (
      <Notice tone="bad">
        {error} <a href="#/">See all bounties</a>
      </Notice>
    );
  if (!data)
    return (
      <div className="skeleton" role="status">
        <span className="sr-only">Loading the bounty</span>
      </div>
    );

  const { bounty, suite, attempt } = data;
  const { terms, status } = bounty;
  const expired = isExpired(terms.deadline);
  return (
    <>
      <p>
        <a href="#/">All bounties</a>
      </p>
      <div className="heading">
        <div>
          <h1>{terms.title}</h1>
          <p className="row tight">
            <StatusTag status={status} expired={expired} />
            {status === Status.Open && <span className="muted">{timeLeft(terms.deadline)}</span>}
          </p>
        </div>
        <Reward bounty={bounty} />
      </div>
      <div className="columns">
        <div className="stack">
          {status === Status.Open && !expired && suite && (
            <Solve
              bounty={bounty}
              suite={suite}
              seed={attempt?.seed}
              commitment={attempt?.commitment}
              onChange={reload}
            />
          )}
          {status === Status.Open && expired && <Refund bounty={bounty} onDone={reload} />}
          {status === Status.Paid && <Delivery bounty={bounty} suite={suite} />}
          {status === Status.Refunded && (
            <Notice>Nobody claimed this bounty in time. The reward went back to the client.</Notice>
          )}
        </div>
        <Terms bounty={bounty} suite={suite} />
      </div>
    </>
  );
}

function Terms({ bounty, suite }: { bounty: BountyView; suite?: Buffer }) {
  const { terms, client, solver, suite_hash, id } = bounty;
  return (
    <aside className="panel" aria-label="Terms">
      <h2>Terms</h2>
      <dl>
        <dt>Client</dt>
        <dd>
          <Explorer kind="account" value={client} />
        </dd>
        {solver && (
          <>
            <dt>Solver</dt>
            <dd>
              <Explorer kind="account" value={solver} />
            </dd>
          </>
        )}
        <dt>Deadline</dt>
        <dd>
          {new Date(Number(terms.deadline) * 1000).toLocaleString("en", {
            day: "numeric",
            month: "short",
            hour: "numeric",
            minute: "2-digit",
          })}
        </dd>
        <dt>Test cases</dt>
        <dd>{terms.cases}</dd>
        <dt>Fuel per case</dt>
        <dd>{terms.fuel_per_case.toLocaleString("en")}</dd>
        <dt>Suite hash</dt>
        <dd className="mono break">{hex(suite_hash)}</dd>
      </dl>
      {suite && (
        <Button kind="quiet" onClick={() => download(`suite-${id}.wasm`, suite)}>
          Download the suite
        </Button>
      )}
    </aside>
  );
}

function Solve({
  bounty,
  suite,
  seed,
  commitment,
  onChange,
}: {
  bounty: BountyView;
  suite: Buffer;
  seed?: Buffer;
  commitment?: Buffer;
  onChange: () => void;
}) {
  const { client, network, signer } = useSession();
  const { terms, id } = bounty;
  const [picked, setPicked] = useState<string>();
  const [solution, setSolution] = useState<Uint8Array>();
  const [fuel, setFuel] = useState<bigint>();
  const [files, setFiles] = useState<{ delivery?: Uint8Array; seal?: Uint8Array }>({});
  const dryRun = useAction();
  const commit = useAction();
  const claim = useAction();
  const saved = signer && loadAttempt(network, id, signer.address);

  const pick = (choice: { id: string } | { file: File }) =>
    dryRun.run(async () => {
      setFuel(undefined);
      setSolution(undefined);
      setPicked("id" in choice ? choice.id : choice.file.name);
      const bytes =
        "id" in choice
          ? await load(SOLUTIONS.find((option) => option.id === choice.id)!.url)
          : await readFile(choice.file);
      const used = (await core()).runSuite(
        suite,
        bytes,
        randomBytes(),
        terms.cases,
        terms.fuel_per_case,
      );
      setSolution(bytes);
      setFuel(used);
    });

  const submitCommit = () =>
    commit.run(async () => {
      if (!signer || !solution) return;
      const salt = randomBytes();
      const digest = Buffer.from((await core()).commitment(salt, solution));
      // Saved first: without the salt the commitment can never be proved.
      saveAttempt(network, id, {
        solver: signer.address,
        salt: hex(salt),
        solution: hex(solution),
      });
      await send(client.commit({ id, solver: signer.address, commitment: digest }));
      onChange();
    });

  const downloadJob = () =>
    commit.run(async () => {
      if (!saved || !seed || !commitment) return;
      const [salt, code] = [fromHex(saved.salt), Buffer.from(saved.solution, "hex")];
      if (hex((await core()).commitment(salt, code)) !== hex(commitment)) {
        throw new Error("This browser does not hold the code you committed to. Commit again.");
      }
      download("job.json", JSON.stringify(makeJob(bounty, suite, code, salt, seed), null, 2));
    });

  const submitClaim = () =>
    claim.run(async () => {
      if (!signer || !files.delivery || !files.seal) return;
      await send(
        client.claim({
          id,
          solver: signer.address,
          delivery: Buffer.from(files.delivery),
          seal: Buffer.from(files.seal),
        }),
      );
      onChange();
    });

  const addFiles = async (list: FileList | null) => {
    const next = { ...files };
    for (const file of list ?? []) {
      if (file.name.startsWith("delivery")) next.delivery = await readFile(file);
      if (file.name.startsWith("seal")) next.seal = await readFile(file);
    }
    setFiles(next);
  };

  return (
    <ol className="flow">
      <li className="panel stack">
        <h2>Check your code</h2>
        <p className="muted">Runs in this tab on a random seed. Nothing is uploaded.</p>
        <ModulePicker label="Solution" examples={SOLUTIONS} value={picked} onPick={pick} />
        {fuel !== undefined && (
          <>
            <Cases total={terms.cases} passed={terms.cases} />
            <Notice tone="good">
              All {terms.cases} cases pass, using at most {fuel.toLocaleString("en")} fuel per case.
            </Notice>
          </>
        )}
        {dryRun.error && <Notice tone="bad">{dryRun.error}.</Notice>}
      </li>
      <li className="panel stack">
        <h2>Commit and get your seed</h2>
        <p className="muted">
          Publishes a hash of your code. The contract answers with the seed your proof must use.
        </p>
        {seed && <p className="seed mono break">seed {hex(seed)}</p>}
        <div className="row">
          <Button
            busy={commit.busy}
            disabled={!signer || !solution}
            onClick={submitCommit}
            kind={seed ? "quiet" : "primary"}
          >
            {!signer ? "Connect a wallet to commit" : seed ? "Commit different code" : "Commit"}
          </Button>
          {seed && (
            <Button busy={commit.busy} onClick={downloadJob} disabled={!saved}>
              Download job.json
            </Button>
          )}
        </div>
        {seed && !saved && (
          <Notice>You committed from another browser. Commit again here, or continue there.</Notice>
        )}
        {commit.error && <Notice tone="bad">{commit.error}</Notice>}
      </li>
      <li className="panel stack">
        <h2>Prove it on your machine</h2>
        <p className="muted">
          Proving keeps your code local. The last command needs x86-64 Linux with Docker. On other
          machines,{" "}
          <a href="https://github.com/trongkhoidev/greenlight#the-wrap-service">
            pay a wrap service over x402
          </a>
          .
        </p>
        <pre tabIndex={0}>{"greenlight prove job.json\ngreenlight wrap receipt.bin seal.bin"}</pre>
      </li>
      <li className="panel stack">
        <h2>Claim the reward</h2>
        <label className="drop">
          <span>
            {files.delivery ? "delivery.bin added" : "Add delivery.bin"},{" "}
            {files.seal ? "seal.bin added" : "add seal.bin"}
          </span>
          <input
            type="file"
            multiple
            accept=".bin"
            onChange={(event) => addFiles(event.target.files)}
          />
        </label>
        <div className="row">
          <Button
            busy={claim.busy}
            disabled={!signer || !seed || !files.delivery || !files.seal}
            onClick={submitClaim}
          >
            Claim
          </Button>
        </div>
        {claim.error && <Notice tone="bad">{claim.error}</Notice>}
      </li>
    </ol>
  );
}

function Refund({ bounty, onDone }: { bounty: BountyView; onDone: () => void }) {
  const { client, signer } = useSession();
  const { busy, error, run } = useAction();
  return (
    <section className="panel stack">
      <h2>The deadline passed without a claim</h2>
      <p className="muted">
        Anyone can send this transaction. The reward always goes back to the client.
      </p>
      <div className="row">
        <Button
          busy={busy}
          disabled={!signer}
          onClick={() =>
            run(async () => {
              await send(client.refund({ id: bounty.id }));
              onDone();
            })
          }
        >
          {signer ? "Return the reward to the client" : "Connect a wallet to refund"}
        </Button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </section>
  );
}

function Delivery({ bounty, suite }: { bounty: BountyView; suite?: Buffer }) {
  const { client, network } = useSession();
  const { terms, id } = bounty;
  const stored = loadClientSecret(network, hex(terms.client_key));
  const [code, setCode] = useState<Uint8Array>();
  const { busy, error, run } = useAction();

  const openWith = (secret: string) =>
    run(async () => {
      const delivery = (await client.delivery({ id })).result;
      if (!delivery || !suite) throw new Error("The delivery is no longer stored on Stellar.");
      const wasm = await core();
      const solution = wasm.open(fromHex(secret), delivery);
      wasm.runSuite(suite, solution, randomBytes(), terms.cases, terms.fuel_per_case);
      setCode(solution);
    });

  return (
    <section className="panel stack">
      <h2>Paid and delivered</h2>
      <p className="muted">
        The contract accepted a proof that the delivered code passes all {terms.cases} cases. Only
        the client’s key opens it.
      </p>
      <Cases total={terms.cases} passed={terms.cases} />
      {code ? (
        <>
          <Notice tone="good">
            Opened {code.length.toLocaleString("en")} bytes. They also pass on a fresh seed.
          </Notice>
          <div className="row">
            <Button onClick={() => download(`solution-${id}.wasm`, code)}>
              Download solution.wasm
            </Button>
          </div>
        </>
      ) : (
        <div className="row">
          {stored && (
            <Button busy={busy} onClick={() => openWith(stored)}>
              Open the code
            </Button>
          )}
          <label className="button quiet upload">
            Open with a .key file
            <input
              type="file"
              accept=".key"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (file) await openWith(await file.text());
              }}
            />
          </label>
        </div>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
    </section>
  );
}
