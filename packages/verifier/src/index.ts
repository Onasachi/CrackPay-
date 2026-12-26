/**
 * The seller's payment verifier. It holds the master seed, gives every payment
 * session its own receiving keyring, and reports what has arrived there.
 *
 * AnomaPay transfers carry no memo, so the receiving address is the reference:
 * a payment found at a session's Pay Address can only be for that session.
 */
import { createHmac } from "node:crypto";
import {
  getPayAddressFromKeyring,
  type SupportedChainConfig,
  type TokenRegistry,
} from "@anomaorg/anoma-app-sdk";
import {
  BackendClient,
  fetchChains,
  fetchOwnedResources,
  findChain,
  findTokenOnChain,
  IndexerClient,
  initAnoma,
  isPaymentTo,
  registerKeyring,
  sessionKeyring,
} from "@crackpay/core";

export type Asset = { chain: SupportedChainConfig; token: TokenRegistry };

export type Payment = {
  amount: bigint;
  transactionHash: string;
  timestamp: number;
};

export type SessionPayments = { total: bigint; payments: Payment[] };

export interface Verifier {
  /** The chain and token this seller is paid in. */
  asset(): Promise<Asset>;
  /** Makes the session's Pay Address live and returns it. */
  openSession(sessionId: string): Promise<{ payAddress: string }>;
  /** Valid payments received at the session's Pay Address so far. */
  payments(sessionId: string): Promise<SessionPayments>;
  /** A secret derived from the master seed, e.g. for signing access tokens. */
  deriveSecret(label: string): Uint8Array;
}

export type VerifierOptions = {
  /** 32 bytes. Every session keyring derives from it: guard it like a wallet key. */
  masterSeed: Uint8Array<ArrayBuffer>;
  network?: string;
  token?: string;
  backend?: BackendClient;
  indexer?: IndexerClient;
};

const CONFIG_TTL_MS = 10 * 60_000;

export const createVerifier = (options: VerifierOptions): Verifier => {
  const {
    masterSeed,
    network = "bsc",
    token: tokenSymbol = "USDT",
    backend = new BackendClient(),
    indexer = new IndexerClient(),
  } = options;
  if (masterSeed.length !== 32) throw new Error("masterSeed must be 32 bytes");

  let cached: { at: number; chains: SupportedChainConfig[]; asset: Asset } | undefined;
  const config = async () => {
    if (cached && Date.now() - cached.at < CONFIG_TTL_MS) return cached;
    await initAnoma();
    const chains = await fetchChains(backend);
    const chain = findChain(chains, network);
    const asset = { chain, token: findTokenOnChain(chain, tokenSymbol) };
    return (cached = { at: Date.now(), chains, asset });
  };

  return {
    asset: async () => (await config()).asset,

    async openSession(sessionId) {
      await initAnoma();
      const keyring = sessionKeyring(masterSeed, sessionId);
      await registerKeyring(indexer, keyring);
      return { payAddress: getPayAddressFromKeyring(keyring) };
    },

    async payments(sessionId) {
      const { chains, asset } = await config();
      const keyring = sessionKeyring(masterSeed, sessionId);
      // Spent resources still count: a swept payment was still a payment.
      const { resources } = await fetchOwnedResources(indexer, keyring, chains);
      const payments = resources
        .filter(r => isPaymentTo(r, keyring, asset.chain, asset.token))
        .map(r => ({
          amount: BigInt(r.quantity),
          transactionHash: r.transactionHash,
          timestamp: r.transactionTimestamp,
        }));
      return {
        payments,
        total: payments.reduce((sum, p) => sum + p.amount, 0n),
      };
    },

    deriveSecret: label =>
      createHmac("sha256", masterSeed).update(`crackpay:secret:${label}`).digest(),
  };
};
