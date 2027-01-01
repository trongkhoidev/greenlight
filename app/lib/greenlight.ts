/** Contract access shared by the web app and the agent. */
import { Buffer } from "buffer";
import { StrKey } from "@stellar/stellar-sdk";
import type { AssembledTransaction, ClientOptions, Result } from "@stellar/stellar-sdk/contract";
import { Client, Status, type Bounty, type Terms } from "./bindings";
import type { Network } from "./networks";

export { Status };
export type { Bounty, Terms };
export type BountyView = Bounty & { id: number };

export interface Signer {
  address: string;
  signTransaction: NonNullable<ClientOptions["signTransaction"]>;
}

/** The job file that `greenlight prove` reads. */
export interface Job {
  suite: string;
  solution: string;
  salt: string;
  seed: string;
  clientKey: string;
  cases: number;
  fuelPerCase: number;
}

/**
 * Turns wallet, network and contract failures into one readable sentence.
 * Contract errors already arrive as the sentence documented in the contract.
 */
export function explain(error: unknown): string {
  const text = String((error as { message?: unknown } | null)?.message ?? error);
  if (/balance is not sufficient|resulting balance|insufficient/i.test(text)) {
    return "The wallet does not hold enough XLM.";
  }
  if (/user.*(declined|rejected|denied)|(declined|rejected|denied).*user/i.test(text))
    return "The wallet declined the request.";
  if (/account not found/i.test(text)) return "This account does not exist on this network yet.";
  return text.split("\n")[0] || "Something went wrong. Try again.";
}

export function connect(network: Network, signer?: Signer): Client {
  return new Client({
    contractId: network.contractId,
    networkPassphrase: network.passphrase,
    rpcUrl: network.rpcUrl,
    publicKey: signer?.address,
    signTransaction: signer?.signTransaction,
  });
}

/** Signs, submits and unwraps a contract call. */
export async function send<T>(
  call: Promise<AssembledTransaction<Result<T>>>,
): Promise<{ value: T; hash: string }> {
  const transaction = await call;
  // Reports a contract error from the simulation before asking for a signature.
  transaction.result.unwrap();
  const sent = await transaction.signAndSend();
  const hash =
    sent.getTransactionResponse && "txHash" in sent.getTransactionResponse
      ? sent.getTransactionResponse.txHash
      : sent.sendTransactionResponse!.hash;
  return { value: sent.result.unwrap(), hash };
}

export async function getBounty(client: Client, id: number): Promise<BountyView> {
  return { ...(await client.bounty({ id })).result.unwrap(), id };
}

/** The newest bounties, highest reward first. */
export async function listBounties(client: Client, limit = 30): Promise<BountyView[]> {
  const count = (await client.count()).result;
  const ids = Array.from({ length: Math.min(count, limit) }, (_, i) => count - 1 - i);
  const bounties = await Promise.all(ids.map((id) => getBounty(client, id)));
  return bounties.sort((a, b) => Number(b.terms.reward - a.terms.reward));
}

export function makeJob(
  bounty: Bounty,
  suite: Uint8Array,
  solution: Uint8Array,
  salt: Uint8Array,
  seed: Uint8Array,
): Job {
  return {
    suite: hex(suite),
    solution: hex(solution),
    salt: hex(salt),
    seed: hex(seed),
    clientKey: hex(bounty.terms.client_key),
    cases: bounty.terms.cases,
    fuelPerCase: Number(bounty.terms.fuel_per_case),
  };
}

export const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

export function fromHex(text: string, length = 32): Buffer {
  const bytes = Buffer.from(text.trim(), "hex");
  if (bytes.length !== length) throw new Error(`Expected ${length * 2} hex characters`);
  return bytes;
}

export const randomBytes = (length = 32): Buffer =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(length)));

const STROOPS = 10_000_000n;

/** Parses a decimal amount exactly; XLM has 7 decimals. */
export function toStroops(text: string): bigint {
  const match = text.trim().match(/^(\d{1,12})(?:\.(\d{1,7}))?$/);
  if (!match) throw new Error("Enter an amount with at most 7 decimals");
  return BigInt(match[1]) * STROOPS + BigInt((match[2] ?? "").padEnd(7, "0"));
}

export function fromStroops(amount: bigint): string {
  const fraction = (amount % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
  return `${amount / STROOPS}${fraction && `.${fraction}`}`;
}

export const isAccount = (address: string): boolean => StrKey.isValidEd25519PublicKey(address);
