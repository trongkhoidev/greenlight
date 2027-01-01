import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { commitment, open, publicKey, runSuite } from "../agent/core";
import { payForWrap } from "../agent/pay";
import { openWallet } from "../agent/wallet";
import { createApp, type Prover } from "../agent/wrap-server";
import { NETWORKS } from "../lib/networks";
import { explain, fromHex, fromStroops, randomBytes, toStroops } from "../lib/greenlight";

const wasm = (name: string) =>
  readFileSync(new URL(`../../examples/wasm/${name}.wasm`, import.meta.url));

test("amounts keep every stroop", () => {
  for (const [text, stroops] of [
    ["10", 100_000_000n],
    ["0.0000001", 1n],
    ["1.5", 15_000_000n],
  ] as const) {
    assert.equal(toStroops(text), stroops);
    assert.equal(fromStroops(stroops), text);
  }
  for (const bad of ["", "-1", "1.12345678", "1e3", "abc", "1."])
    assert.throws(() => toStroops(bad));
});

test("errors become one sentence", () => {
  assert.equal(explain(new Error("The deadline has passed.\n at x")), "The deadline has passed.");
  assert.equal(explain(new Error("All were rejected by X.")), "All were rejected by X.");
  assert.equal(explain({ message: "User declined access" }), "The wallet declined the request.");
});

test("keys are checked for length", () => {
  assert.throws(() => fromHex("abcd"));
  assert.equal(fromHex("00".repeat(32)).length, 32);
});

test("the WASM build agrees with the prover on what passes", () => {
  const suite = wasm("payout_split_suite");
  assert.ok(runSuite(suite, wasm("payout_split_solution"), randomBytes(), 16, 1_000_000n) > 0n);
  assert.throws(
    () => runSuite(suite, wasm("payout_split_wrong"), randomBytes(), 16, 1_000_000n),
    /Case 2 gave a wrong answer/,
  );
  assert.equal(commitment(randomBytes(), suite).length, 32);
  assert.throws(() => open(randomBytes(), publicKey(randomBytes())), /does not open/);
});

const seal = Buffer.from("seal");
let wraps = 0;
const prover: Prover = {
  verify: async (receipt) => {
    if (receipt.toString() === "bad") throw new Error("invalid");
  },
  wrap: async () => {
    wraps += 1;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return seal;
  },
};

async function start(payment?: Parameters<typeof createApp>[2]) {
  const server = createApp("G".padEnd(56, "A"), prover, payment).listen(0);
  after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}/wrap`;
  return (body: string) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });
}

test("a bad receipt is refused before payment and a good one costs money", async () => {
  const post = await start();
  assert.equal((await post("bad")).status, 400);
  assert.equal((await post("")).status, 400);
  const unpaid = await post("good");
  assert.equal(unpaid.status, 402);
  const terms = JSON.parse(atob(unpaid.headers.get("payment-required")!));
  assert.equal(terms.accepts[0].network, "stellar:testnet");
  assert.equal(terms.accepts[0].amount, "5000000");
  assert.equal(wraps, 0);
});

test("a paid call returns the seal, one at a time", async () => {
  const post = await start((_req, _res, next) => next());
  const first = post("good");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await post("good")).status, 503);
  assert.deepEqual(Buffer.from(await (await first).arrayBuffer()), seal);
  assert.equal((await post("good")).status, 200);
});

// Settles a real payment on testnet. WRAP_SECONDS imitates a slow wrap.
test("a wrap is paid for over x402", async () => {
  const [seller, buyer] = await Promise.all([
    openWallet(NETWORKS.testnet),
    openWallet(NETWORKS.testnet),
  ]);
  const slow: Prover = {
    verify: async () => {},
    wrap: async () => {
      const seconds = Number(process.env.WRAP_SECONDS ?? 0);
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      return seal;
    },
  };
  const server = createApp(seller.address, slow).listen(0);
  after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;
  const paid = await payForWrap(url, Buffer.from("receipt"), buyer.secret);
  assert.deepEqual(paid.seal, seal);
  assert.match(paid.transaction, /^[0-9a-f]{64}$/);
});
