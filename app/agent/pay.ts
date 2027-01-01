import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

/** Buys one wrap. Pays only after the service has accepted the receipt. */
export async function payForWrap(url: string, receipt: Buffer, secret: string) {
  const signer = createEd25519Signer(secret, "stellar:testnet");
  const client = new x402Client().register("stellar:testnet", new ExactStellarScheme(signer));
  const response = await wrapFetchWithPayment(fetch, client)(new URL("/wrap", url), {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: new Uint8Array(receipt),
  });
  if (!response.ok)
    throw new Error(`The wrap service answered ${response.status}: ${await response.text()}`);
  const header = response.headers.get("PAYMENT-RESPONSE");
  if (!header) throw new Error("The wrap service sent no payment receipt");
  return {
    seal: Buffer.from(await response.arrayBuffer()),
    transaction: decodePaymentResponseHeader(header).transaction,
  };
}
