/** Secrets that exist only in this browser, per network and bounty. */
import { Buffer } from "buffer";
import type { Network } from "../lib/networks";

export interface SavedAttempt {
  solver: string;
  salt: string;
  solution: string;
}

const key = (kind: string, network: Network, id: string | number) =>
  `greenlight:${kind}:${network.contractId}:${id}`;

/** Keyed by public key, so it can be saved before the bounty has an ID. */
export const saveClientSecret = (network: Network, publicKey: string, secret: string) =>
  localStorage.setItem(key("client", network, publicKey), secret);
export const loadClientSecret = (network: Network, publicKey: string) =>
  localStorage.getItem(key("client", network, publicKey));

export const saveAttempt = (network: Network, id: number, attempt: SavedAttempt) =>
  localStorage.setItem(key("attempt", network, `${id}:${attempt.solver}`), JSON.stringify(attempt));
export function loadAttempt(network: Network, id: number, solver: string): SavedAttempt | null {
  const text = localStorage.getItem(key("attempt", network, `${id}:${solver}`));
  return text ? JSON.parse(text) : null;
}

export function download(name: string, content: string | Uint8Array) {
  const body = typeof content === "string" ? content : Buffer.from(content);
  const url = URL.createObjectURL(new Blob([body as BlobPart]));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
