/**
 * The seller's payment verifier. It holds the master seed, gives every payment
 * session its own receiving keyring, and reports what has arrived there.
 *
 * AnomaPay transfers carry no memo, so the receiving address is the reference:
 * a payment found at a session's Pay Address can only be for that session.
 */
import { createHmac } from "node:crypto";
import {
  decodePayAddress,
  getPayAddressFromKeyring,
  isValidPayAddress,
  getUserPublicKeysFromKeyring,
  InsufficientResourcesError,
  type SupportedChainConfig,
  type TokenRegistry,
} from "@anomaorg/anoma-app-sdk";
import {
  BackendClient,
  buildSweep,
  buildTransfer,
  fetchChains,
  fetchOwnedResources,
  fetchUnspentResources,
  findChain,
  findTokenOnChain,
  IndexerClient,
  initAnoma,
  isPaymentTo,
  keyringFromSeed,
  registerKeyring,
  sessionKeyring,
  waitForTransaction,
} from "@crackpay/core";
import type { Address } from "viem";

export type Asset = { chain: SupportedChainConfig; token: TokenRegistry };

export type Payment = {
  amount: bigint;
  transactionHash: string;
  timestamp: number;
};

export type SessionPayments = { total: bigint; payments: Payment[] };

/** What a paywall needs: open sessions and see what was paid into them. */
export interface PaymentVerifier {
  /** The chain and token this seller is paid in. */
  asset(): Promise<Asset>;
  /** Makes the session's Pay Address live and returns it. */
  openSession(sessionId: string): Promise<{ payAddress: string }>;
  /** Valid payments received at the session's Pay Address so far. */
  payments(sessionId: string): Promise<SessionPayments>;
  /** A secret derived from the master seed, e.g. for signing access tokens. */
  deriveSecret(label: string): Uint8Array;
}

/** A payment verifier that can also move the seller's money. */
export interface Verifier extends PaymentVerifier {
  /**
   * Where swept payments collect. A hot treasury is the keyring of the master
   * seed. A cold one is an outside wallet: its balance is not visible from here.
   */
  treasury(): Promise<
    | { custody: "hot"; payAddress: string; balance: bigint }
    | { custody: "cold"; payAddress: string; balance: null }
  >;
  /**
   * Moves a session's unspent payment to the treasury, less the network fee.
   * With `send: false` it only prices the move.
   */
  sweep(sessionId: string, options: { send: boolean }): Promise<SweepResult>;
  /** Withdraws from a hot treasury to an ordinary wallet address. Throws when the treasury is cold. */
  payout(options: { to: Address; amount: bigint; send: boolean }): Promise<PayoutResult>;
}

export type SweepResult = {
  sessionId: string;
  /** Unspent, valid payment sitting in the session keyring. */
  balance: bigint;
  fee: bigint;
  /** What reaches the treasury. */
  net: bigint;
  status:
    | "empty"
    /** The fee is at least the balance: sweeping would lose money. */
    | "uneconomic"
    | "quoted"
    | "swept";
  requestId?: string;
  transactionHash?: string | null;
};

export type PayoutResult = {
  amount: bigint;
  fee: bigint;
  status: "quoted" | "paid";
  requestId?: string;
  transactionHash?: string | null;
};

export type VerifierOptions = {
  /** 32 bytes. Every session keyring derives from it: guard it like a wallet key. */
  masterSeed: Uint8Array<ArrayBuffer>;
  network?: string;
  token?: string;
  /**
   * A cold treasury: the Pay Address of a wallet whose seed is kept off this
   * machine. Sweeps go there, and this machine can then neither see nor spend
   * what was swept. Without it, sweeps collect in the keyring of `masterSeed`.
   */
  treasuryPayAddress?: string;
  backend?: BackendClient;
  indexer?: IndexerClient;
};

const CONFIG_TTL_MS = 10 * 60_000;

export const createVerifier = (options: VerifierOptions): Verifier => {
  const {
    masterSeed,
    network = "bsc",
    token: tokenSymbol = "USDT",
    treasuryPayAddress,
    backend = new BackendClient(),
    indexer = new IndexerClient(),
  } = options;
  if (masterSeed.length !== 32) throw new Error("masterSeed must be 32 bytes");
  if (treasuryPayAddress !== undefined && !isValidPayAddress(treasuryPayAddress)) {
    // Refuse to start: a mistyped address would send revenue where nobody can spend it.
    throw new Error("treasuryPayAddress is not a valid Pay Address");
  }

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

    async treasury() {
      if (treasuryPayAddress) {
        return { custody: "cold", payAddress: treasuryPayAddress, balance: null };
      }
      const { chains, asset } = await config();
      const main = keyringFromSeed(masterSeed);
      const { resources } = await fetchUnspentResources(indexer, main, chains);
      return {
        custody: "hot",
        payAddress: getPayAddressFromKeyring(main),
        balance: resources
          .filter(r => isPaymentTo({ ...r, spent: false }, main, asset.chain, asset.token))
          .reduce((sum, r) => sum + BigInt(r.quantity), 0n),
      };
    },

    async sweep(sessionId, { send }) {
      const { chains, asset } = await config();
      const keyring = sessionKeyring(masterSeed, sessionId);
      const { resources } = await fetchUnspentResources(indexer, keyring, chains);
      const spendable = resources.filter(r =>
        isPaymentTo(r, keyring, asset.chain, asset.token)
      );
      const balance = spendable.reduce((sum, r) => sum + BigInt(r.quantity), 0n);
      if (balance === 0n) {
        return { sessionId, balance, fee: 0n, net: 0n, status: "empty" };
      }
      const built = await buildSweep({
        backend,
        chain: asset.chain,
        keyring,
        resources: spendable,
        token: asset.token,
        to: {
          type: "AnomaAddress",
          userPublicKeys: treasuryPayAddress
            ? decodePayAddress(treasuryPayAddress)
            : getUserPublicKeysFromKeyring(keyringFromSeed(masterSeed)),
        },
      }).catch(error => {
        if (error instanceof InsufficientResourcesError) return undefined;
        throw error;
      });
      if (!built) {
        return { sessionId, balance, fee: balance, net: 0n, status: "uneconomic" };
      }
      const quote = { sessionId, balance, fee: built.fee, net: built.amount };
      if (!send) return { ...quote, status: "quoted" };
      const { requestId } = await backend.transfer(asset.chain.network, built.parameters);
      const result = await waitForTransaction(backend, requestId);
      if (result.status !== "completed") {
        throw new Error(`Sweep of ${sessionId} ${result.status}: ${result.error ?? requestId}`);
      }
      return { ...quote, status: "swept", requestId, transactionHash: result.transactionHash };
    },

    async payout({ to, amount, send }) {
      if (treasuryPayAddress) {
        throw new Error(
          "The treasury is cold: its seed is not on this machine. Pay out from the wallet that holds it."
        );
      }
      const { chains, asset } = await config();
      const main = keyringFromSeed(masterSeed);
      const { resources } = await fetchUnspentResources(indexer, main, chains);
      const { parameters, fee } = await buildTransfer({
        backend,
        chain: asset.chain,
        keyring: main,
        resources: resources.filter(r =>
          isPaymentTo(r, main, asset.chain, asset.token)
        ),
        token: asset.token,
        receivers: [{ type: "EvmAddress", address: to, quantity: amount }],
      });
      if (!send) return { amount, fee, status: "quoted" };
      const { requestId } = await backend.transfer(asset.chain.network, parameters);
      const result = await waitForTransaction(backend, requestId);
      if (result.status !== "completed") {
        throw new Error(`Payout ${result.status}: ${result.error ?? requestId}`);
      }
      return { amount, fee, status: "paid", requestId, transactionHash: result.transactionHash };
    },
  };
};
