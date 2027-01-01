export type NetworkName = "testnet" | "mainnet";

export interface Network {
  name: NetworkName;
  passphrase: string;
  rpcUrl: string;
  /** Empty until the contract is deployed on that network. */
  contractId: string;
  /** Stellar Asset Contract of native XLM. */
  xlm: string;
  explorer: string;
}

export const NETWORKS: Record<NetworkName, Network> = {
  testnet: {
    name: "testnet",
    passphrase: "Test SDF Network ; September 2015",
    rpcUrl: "https://soroban-testnet.stellar.org",
    // The browser tests build with their own contract, to keep this list clean.
    contractId:
      import.meta.env?.VITE_TESTNET_CONTRACT ??
      "CBYLHAIYPCWATW6ARUZ2MG6IAFH6JPXGCJURO2S2TD7QQ36Y6JJMOCTA",
    xlm: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    explorer: "https://stellar.expert/explorer/testnet",
  },
  mainnet: {
    name: "mainnet",
    passphrase: "Public Global Stellar Network ; September 2015",
    rpcUrl: "https://mainnet.sorobanrpc.com",
    contractId: "",
    xlm: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
    explorer: "https://stellar.expert/explorer/public",
  },
};
