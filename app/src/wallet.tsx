import {
  getNetworkDetails,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import { Keypair } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { connect, type Signer } from "../lib/greenlight";
import type { Client } from "../lib/bindings";
import { NETWORKS, type Network, type NetworkName } from "../lib/networks";

interface Session {
  network: Network;
  setNetwork: (name: NetworkName) => void;
  signer?: Signer;
  client: Client;
  useTestWallet: () => Promise<void>;
  useExtension: () => Promise<void>;
  disconnect: () => void;
}

const Context = createContext<Session | null>(null);
const TEST_WALLET = "greenlight:test-wallet";
const NETWORK = "greenlight:network";

function testSigner(secret: string): Signer {
  const keypair = Keypair.fromSecret(secret);
  const { signTransaction } = basicNodeSigner(keypair, NETWORKS.testnet.passphrase);
  return { address: keypair.publicKey(), signTransaction };
}

function savedSigner(network: NetworkName): Signer | undefined {
  const secret = localStorage.getItem(TEST_WALLET);
  return network === "testnet" && secret ? testSigner(secret) : undefined;
}

function firstNetwork(): NetworkName {
  const wanted =
    new URLSearchParams(location.search).get("network") ?? localStorage.getItem(NETWORK);
  return wanted === "mainnet" && NETWORKS.mainnet.contractId ? "mainnet" : "testnet";
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [name, setName] = useState<NetworkName>(firstNetwork);
  const [signer, setSigner] = useState<Signer | undefined>(() => savedSigner(name));
  const network = NETWORKS[name];

  const session = useMemo<Session>(
    () => ({
      network,
      signer,
      client: connect(network, signer),
      setNetwork(next) {
        localStorage.setItem(NETWORK, next);
        setName(next);
        setSigner(savedSigner(next));
      },
      async useTestWallet() {
        const keypair = Keypair.random();
        const response = await fetch(`https://friendbot.stellar.org/?addr=${keypair.publicKey()}`);
        if (!response.ok) throw new Error("Friendbot is busy. Try again in a minute.");
        localStorage.setItem(TEST_WALLET, keypair.secret());
        setSigner(testSigner(keypair.secret()));
      },
      async useExtension() {
        if (!(await isConnected()).isConnected)
          throw new Error("Varial (formerly Freighter) was not found in this browser.");
        const access = await requestAccess();
        if (access.error) throw new Error(access.error.message);
        const details = await getNetworkDetails();
        if (details.networkPassphrase !== network.passphrase) {
          throw new Error(`Switch the wallet to ${network.name} and connect again.`);
        }
        setSigner({
          address: access.address,
          signTransaction: async (xdr) => {
            const signed = await signTransaction(xdr, {
              networkPassphrase: network.passphrase,
              address: access.address,
            });
            if (signed.error) throw new Error(signed.error.message);
            return signed;
          },
        });
      },
      disconnect() {
        localStorage.removeItem(TEST_WALLET);
        setSigner(undefined);
      },
    }),
    [network, signer],
  );
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

export function useSession(): Session {
  const session = useContext(Context);
  if (!session) throw new Error("useSession needs SessionProvider");
  return session;
}
