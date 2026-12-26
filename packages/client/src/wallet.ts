import {
  decodePayAddress,
  getPayAddressFromKeyring,
  getResourcesForToken,
  InsufficientResourcesError,
  isValidPayAddress,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import {
  BackendClient,
  balancesOf,
  buildTransfer,
  fetchChains,
  fetchUnspentResources,
  findChain,
  findTokenOnChain,
  IndexerClient,
  initAnoma,
  waitForTransaction,
} from "@crackpay/core";
import type { Address } from "viem";

export type WalletAsset = { address: Address; decimals: number };

export type PreparedPayment = {
  /** Protocol fee, in the token's smallest unit, on top of the amount. */
  fee: bigint;
  /** The backend's estimate of how long proving will take. */
  etaSeconds?: number;
  /** Submits the transfer and resolves once it has completed on chain. */
  send(onSubmitted?: (requestId: string) => void): Promise<{
    requestId: string;
    transactionHash: string | null;
  }>;
};

export type TransferOutcome = {
  status: "completed" | "failed" | "pending";
  transactionHash?: string | null;
  error?: string;
};

/** What the client needs from a shielded wallet. */
export interface Wallet {
  /** The fate of a transfer submitted earlier, by its request ID. */
  outcome(requestId: string): Promise<TransferOutcome>;
  payAddress(): Promise<string>;
  balances(): Promise<{ symbol: string; network: string; amount: string; formatted: string }[]>;
  /** The token as the wallet's own backend defines it, never as an offer claims. */
  asset(network: string, symbol: string): Promise<WalletAsset>;
  /** Builds and prices a transfer without sending it. Throws if funds are short. */
  prepare(payment: {
    payTo: string;
    amount: bigint;
    network: string;
    symbol: string;
  }): Promise<PreparedPayment>;
}

/** Thrown by `prepare` when the wallet cannot cover amount plus fee. */
export class WalletShortError extends Error {}

/**
 * Thrown by `send` when the network reports the transfer failed. This is a
 * definite answer: nothing left the wallet. Any other error from `send` means
 * the outcome is unknown.
 */
export class TransferRejectedError extends Error {}

/** A wallet backed by an AnomaPay keyring and the hosted services. */
export const anomaWallet = (
  keyring: UserKeyring,
  services: { backend?: BackendClient; indexer?: IndexerClient } = {}
): Wallet => {
  const backend = services.backend ?? new BackendClient();
  const indexer = services.indexer ?? new IndexerClient();
  const chains = async () => {
    await initAnoma();
    return fetchChains(backend);
  };

  return {
    payAddress: async () => {
      await initAnoma();
      return getPayAddressFromKeyring(keyring);
    },

    async balances() {
      const all = await chains();
      const { resources } = await fetchUnspentResources(indexer, keyring, all);
      return balancesOf(resources, all).map(b => ({
        symbol: b.token.symbol,
        network: b.token.network,
        amount: b.raw.toString(),
        formatted: b.formatted,
      }));
    },

    async outcome(requestId) {
      const result = await backend.transactionResult(requestId);
      const status: TransferOutcome["status"] =
        result.status === "completed"
          ? "completed"
          : result.status === "failed"
            ? "failed"
            : "pending";
      return {
        status,
        transactionHash: result.transactionHash,
        error: result.error,
      };
    },

    async asset(network, symbol) {
      const token = findTokenOnChain(findChain(await chains(), network), symbol);
      return { address: token.address, decimals: token.decimals };
    },

    async prepare({ payTo, amount, network, symbol }) {
      if (!isValidPayAddress(payTo)) throw new Error("Invalid Pay Address");
      const all = await chains();
      const chain = findChain(all, network);
      const token = findTokenOnChain(chain, symbol);
      const { resources } = await fetchUnspentResources(indexer, keyring, all);
      const spendable = getResourcesForToken(
        token.address,
        resources.filter(r => r.chainId === chain.chainId)
      );
      // An empty wallet makes the SDK throw a bare error, not InsufficientResourcesError.
      if (spendable.length === 0) throw new WalletShortError("The wallet holds none of this token");
      const { parameters, fee } = await buildTransfer({
        backend,
        chain,
        keyring,
        resources: spendable,
        token,
        receivers: [
          { type: "AnomaAddress", userPublicKeys: decodePayAddress(payTo), quantity: amount },
        ],
      }).catch(error => {
        if (error instanceof InsufficientResourcesError) {
          throw new WalletShortError(error.message);
        }
        throw error;
      });
      const eta = (await backend
        .estimateDuration(chain.network, parameters)
        .catch(() => undefined)) as { estimatedTotalSeconds?: number } | undefined;

      return {
        fee,
        etaSeconds: eta?.estimatedTotalSeconds,
        async send(onSubmitted) {
          const { requestId } = await backend.transfer(chain.network, parameters);
          onSubmitted?.(requestId);
          const result = await waitForTransaction(backend, requestId);
          if (result.status !== "completed") {
            throw new TransferRejectedError(result.error ?? `Transfer ${result.status}`);
          }
          return { requestId, transactionHash: result.transactionHash };
        },
      };
    },
  };
};
