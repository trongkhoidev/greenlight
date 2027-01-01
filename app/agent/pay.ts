import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { Agent, setGlobalDispatcher } from "undici";
import { NETWORKS } from "../lib/networks";

/** The most a service may ask for one wrap: 1 XLM. */
const MAX_PRICE = "10000000";

// Node gives up on a response after five minutes, and a wrap can take longer.
// Match the time for which the payment stays valid.
setGlobalDispatcher(new Agent({ headersTimeout: 900_000 }));

/** Buys one wrap. Pays only after the service has accepted the receipt. */
export async function payForWrap(url: string, receipt: Buffer, secret: string) {
  const signer = createEd25519Signer(secret, "stellar:testnet");
  const client = new x402Client()
    .register("stellar:testnet", new ExactStellarScheme(signer))
    .setSpendControls({
      allowedAssets: [
        {
          network: "stellar:testnet",
          asset: NETWORKS.testnet.xlm,
          maxAmountPerPayment: MAX_PRICE,
        },
      ],
    });
  const post = () =>
    wrapFetchWithPayment(fetch, client)(new URL("/wrap", url), {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array(receipt),
    });
  let response = await post();
  // 402 after paying means that the payment did not settle, so nothing was
  // charged. The public facilitator does this when it is busy.
  for (let retry = 0; response.status === 402 && retry < 3; retry++) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    response = await post();
  }
  if (!response.ok) {
    const settled = response.headers.get("PAYMENT-RESPONSE");
    const reason = settled
      ? decodePaymentResponseHeader(settled).errorReason
      : await response.text();
    throw new Error(`The wrap service answered ${response.status}: ${reason}`);
  }
  const header = response.headers.get("PAYMENT-RESPONSE");
  if (!header) throw new Error("The wrap service sent no payment receipt");
  return {
    seal: Buffer.from(await response.arrayBuffer()),
    transaction: decodePaymentResponseHeader(header).transaction,
  };
}
