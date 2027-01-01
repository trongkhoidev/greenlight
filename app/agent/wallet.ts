import { Keypair } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import type { Signer } from "../lib/greenlight";
import type { Network } from "../lib/networks";

export interface Wallet extends Signer {
  secret: string;
}

/** Uses GREENLIGHT_SECRET, or makes a throwaway testnet account through Friendbot. */
export async function openWallet(network: Network): Promise<Wallet> {
  const secret = process.env.GREENLIGHT_SECRET;
  if (!secret && network.name !== "testnet") throw new Error("Set GREENLIGHT_SECRET on mainnet");
  const keypair = secret ? Keypair.fromSecret(secret) : Keypair.random();
  const address = keypair.publicKey();
  if (!secret) {
    const response = await fetch(`https://friendbot.stellar.org/?addr=${address}`);
    if (!response.ok) throw new Error(`Friendbot answered ${response.status}`);
  }
  const { signTransaction } = basicNodeSigner(keypair, network.passphrase);
  return { address, secret: keypair.secret(), signTransaction };
}
