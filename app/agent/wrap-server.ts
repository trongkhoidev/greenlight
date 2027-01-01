/**
 * Sells the one step a solver may not be able to run: turning a RISC Zero
 * receipt into a Groth16 seal needs x86-64 and Docker. Paid per call over x402.
 *
 * The server sees only the receipt. The solution never leaves the solver.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import express, { type Express, type RequestHandler } from "express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { NETWORKS } from "../lib/networks";

const NETWORK = "stellar:testnet";
/** 0.5 XLM. */
export const WRAP_PRICE = "5000000";
const RECEIPT_LIMIT = "1mb";

export interface Prover {
  verify(receipt: Buffer): Promise<void>;
  wrap(receipt: Buffer): Promise<Buffer>;
}

const run = promisify(execFile);
const bin = process.env.GREENLIGHT_BIN ?? "greenlight";

async function withReceipt<T>(receipt: Buffer, use: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "greenlight-"));
  try {
    writeFileSync(join(dir, "receipt.bin"), receipt);
    return await use(dir);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

export const localProver: Prover = {
  verify: (receipt) =>
    withReceipt(
      receipt,
      async (dir) => void (await run(bin, ["verify", join(dir, "receipt.bin")])),
    ),
  wrap: (receipt) =>
    withReceipt(receipt, async (dir) => {
      await run(bin, ["wrap", join(dir, "receipt.bin"), join(dir, "seal.bin")]);
      return readFileSync(join(dir, "seal.bin"));
    }),
};

export function createApp(payTo: string, prover: Prover, payment?: RequestHandler): Express {
  const app = express();
  // Wrapping takes minutes and most of the machine's memory, so one at a time.
  let busy = false;

  const checkReceipt: RequestHandler = async (req, res, next) => {
    if (busy) {
      res.status(503).set("Retry-After", "120").json({ error: "Busy with another proof" });
      return;
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "Send receipt.bin as application/octet-stream" });
      return;
    }
    try {
      await prover.verify(req.body);
      next();
    } catch {
      res.status(400).json({ error: "The receipt is not a valid Greenlight proof" });
    }
  };

  const charge =
    payment ??
    paymentMiddleware(
      {
        "POST /wrap": {
          accepts: {
            scheme: "exact",
            network: NETWORK,
            price: { asset: NETWORKS.testnet.xlm, amount: WRAP_PRICE },
            payTo,
            // The payment settles after the work, so it must outlive the work.
            maxTimeoutSeconds: 900,
          },
          description: "Wrap one RISC Zero receipt into a seal that Stellar can verify",
          mimeType: "application/octet-stream",
        },
      },
      new x402ResourceServer(
        new HTTPFacilitatorClient({ url: "https://x402.org/facilitator" }),
      ).register(NETWORK, new ExactStellarScheme()),
    );

  // A bad receipt is refused before any payment is asked for. A failed wrap
  // answers 500, which x402 does not settle.
  app.post(
    "/wrap",
    express.raw({ type: "application/octet-stream", limit: RECEIPT_LIMIT }),
    checkReceipt,
    charge,
    async (req, res) => {
      if (busy) {
        res.status(503).json({ error: "Busy with another proof" });
        return;
      }
      busy = true;
      try {
        res.type("application/octet-stream").send(await prover.wrap(req.body));
      } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Wrapping failed; you were not charged" });
      } finally {
        busy = false;
      }
    },
  );
  return app;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const payTo = process.env.PAY_TO;
  if (!payTo) throw new Error("Set PAY_TO to the Stellar account that receives payments");
  const port = Number(process.env.PORT ?? 4021);
  createApp(payTo, localProver).listen(port, () => console.log(`wrap service on :${port}`));
}
