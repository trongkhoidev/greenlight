/**
 * Headless client and solver. Each command prints the transactions it sends.
 *
 *   post  <suite.wasm> --title "..." --reward 10 [--cases 16] [--fuel 1000000] [--days 7]
 *   solve <id> <solution.wasm> [--wrap-url http://localhost:4021]
 *   claim <id> <solver address> <dir with receipt.bin and delivery.bin> [--wrap-url ...]
 *   open  <id> <client.key> <out.wasm>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  connect,
  explain,
  fromHex,
  fromStroops,
  getBounty,
  hex,
  makeJob,
  randomBytes,
  send,
  toStroops,
} from "../lib/greenlight";
import { NETWORKS, type NetworkName } from "../lib/networks";
import { commitment, open, publicKey, runSuite } from "./core";
import { payForWrap } from "./pay";
import { greenlight } from "./prover";
import { openWallet, type Wallet } from "./wallet";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    network: { type: "string", default: "testnet" },
    title: { type: "string" },
    reward: { type: "string" },
    cases: { type: "string", default: "16" },
    fuel: { type: "string", default: "1000000" },
    days: { type: "string", default: "7" },
    "wrap-url": { type: "string" },
    work: { type: "string", default: "work" },
  },
});
const [command, ...args] = positionals;
const network = NETWORKS[values.network as NetworkName];

const txLink = (hash: string) => `${network.explorer}/tx/${hash}`;

function need(value: string | undefined, name: string): string {
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

async function post(suitePath: string) {
  const title = need(values.title, "--title");
  const reward = toStroops(need(values.reward, "--reward"));
  const wallet = await openWallet(network);
  const clientSecret = randomBytes();
  // Written before the money moves: losing this key means losing the delivery.
  mkdirSync(values.work, { recursive: true });
  const keyPath = join(values.work, `client-${hex(clientSecret.subarray(0, 4))}.key`);
  writeFileSync(keyPath, hex(clientSecret), { mode: 0o600 });

  const { value: id, hash } = await send(
    connect(network, wallet).post({
      client: wallet.address,
      terms: {
        title,
        token: network.xlm,
        reward,
        deadline: BigInt(Math.floor(Date.now() / 1000) + Number(values.days) * 86_400),
        client_key: Buffer.from(publicKey(clientSecret)),
        cases: Number(values.cases),
        fuel_per_case: BigInt(values.fuel),
      },
      suite: readFileSync(suitePath),
    }),
  );
  console.log(`bounty ${id} posted by ${wallet.address}\n  ${txLink(hash)}\n  key: ${keyPath}`);
}

async function solve(id: number, solutionPath: string) {
  const reader = connect(network);
  const bounty = await getBounty(reader, id);
  const suite = (await reader.suite({ id })).result;
  if (!suite) throw new Error("The suite is no longer stored");
  const { terms } = bounty;
  const solution = readFileSync(solutionPath);

  console.log(`bounty ${id}: ${terms.title}, ${fromStroops(terms.reward)} XLM`);
  const fuel = runSuite(suite, solution, randomBytes(), terms.cases, terms.fuel_per_case);
  console.log(`dry run passed, at most ${fuel} fuel per case`);

  const wallet = await openWallet(network);
  const client = connect(network, wallet);
  const salt = randomBytes();
  const committed = await send(
    client.commit({
      id,
      solver: wallet.address,
      commitment: Buffer.from(commitment(salt, solution)),
    }),
  );
  console.log(`committed as ${wallet.address}\n  ${txLink(committed.hash)}`);

  const dir = join(values.work, `bounty-${id}`);
  mkdirSync(dir, { recursive: true });
  const job = makeJob(bounty, suite, solution, salt, committed.value);
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  greenlight("prove", join(dir, "job.json"), "--out", dir);

  await claim(id, wallet.address, dir, wallet);
}

/**
 * Wraps the receipt in `dir` and claims. The reward always goes to `solver`, and
 * anyone may send the claim, so this can also finish a run that stopped.
 */
async function claim(id: number, solver: string, dir: string, wallet: Wallet) {
  const [receipt, seal] = [join(dir, "receipt.bin"), join(dir, "seal.bin")];
  if (values["wrap-url"]) {
    const paid = await payForWrap(values["wrap-url"], readFileSync(receipt), wallet.secret);
    writeFileSync(seal, paid.seal);
    console.log(`paid for the wrap over x402\n  ${txLink(paid.transaction)}`);
  } else {
    greenlight("wrap", receipt, seal);
  }

  const claimed = await send(
    connect(network, wallet).claim({
      id,
      solver,
      delivery: readFileSync(join(dir, "delivery.bin")),
      seal: readFileSync(seal),
    }),
  );
  console.log(`claimed for ${solver}\n  ${txLink(claimed.hash)}`);
}

async function openDelivery(id: number, keyPath: string, outPath: string) {
  const client = connect(network);
  const [{ terms }, suite, delivery] = await Promise.all([
    getBounty(client, id),
    client.suite({ id }).then((tx) => tx.result),
    client.delivery({ id }).then((tx) => tx.result),
  ]);
  if (!suite || !delivery) throw new Error("Nothing has been delivered for this bounty");
  const solution = open(fromHex(readFileSync(keyPath, "utf8")), delivery);
  runSuite(suite, solution, randomBytes(), terms.cases, terms.fuel_per_case);
  writeFileSync(outPath, solution);
  console.log(`opened ${solution.length} bytes into ${outPath}; they pass on a fresh seed too`);
}

try {
  if (!network?.contractId) throw new Error(`Greenlight is not deployed on ${values.network}`);
  if (command === "post") await post(need(args[0], "suite"));
  else if (command === "solve") await solve(Number(need(args[0], "id")), need(args[1], "solution"));
  else if (command === "claim") {
    const id = Number(need(args[0], "id"));
    await claim(id, need(args[1], "solver"), need(args[2], "directory"), await openWallet(network));
  } else if (command === "open") {
    await openDelivery(Number(need(args[0], "id")), need(args[1], "key"), need(args[2], "output"));
  } else throw new Error("Use post, solve, claim or open");
} catch (error) {
  console.error(`error: ${explain(error)}`);
  process.exitCode = 1;
}
