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
  type UserKeyring,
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

export { isValidPayAddress };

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
  /** Resolves once every opened session's key has been registered with the indexer, or given up on. */
  registrationsIdle(): Promise<void>;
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
   *
   * With `share`, that amount of it goes to another Pay Address in the same transfer, whole:
   * the network fee comes out of the treasury's part. For a seller that takes payments on
   * someone else's behalf. If the payment does not cover the share and the fee, nothing moves.
   */
  sweep(sessionId: string, options: { send: boolean; share?: SweepShare }): Promise<SweepResult>;
  /** Withdraws from a hot treasury to an ordinary wallet address. Throws when the treasury is cold. */
  payout(options: { to: Address; amount: bigint; send: boolean }): Promise<PayoutResult>;
}

export type SweepShare = { payAddress: string; amount: bigint };

export type SweepResult = {
  sessionId: string;
  /** What went, or would go, to the `share` address. */
  shared?: bigint;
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
  /**
   * How session keys are registered with the indexer. Registration runs off the request path, one
   * key at a time: the indexer limits how fast keys may be added, and an offer must not wait on it.
   */
  registration?: {
    /** Pause between two registrations. Default 400 ms. */
    intervalMs?: number;
    /**
     * Most keys waiting at once. Past it, `openSession` throws `RegistrationBusyError`, so every
     * offer that is issued has its key registered well inside the time a payment takes to prove.
     * Default 24.
     */
    maxPending?: number;
    /** Tries per key before giving up; the key is then registered when the session is claimed. Default 6. */
    maxAttempts?: number;
    onError?: (error: unknown, sessionId: string) => void;
  };
};

/** Too many session keys are waiting to be registered. Nothing was opened; try again shortly. */
export class RegistrationBusyError extends Error {
  constructor() {
    super("Too many offers are being opened at once");
    this.name = "RegistrationBusyError";
  }
}

const wait = (ms: number) =>
  new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms);
    // A queue that is only waiting must not keep a script alive.
    timer.unref?.();
  });

/**
 * Registers keys with the indexer in order, paced, retrying a refusal with a growing pause. A key
 * stays at the head of the queue while it is retried, so keys are registered in the order their
 * offers went out.
 */
const createRegistrar = (
  register: (keyring: UserKeyring) => Promise<unknown>,
  { intervalMs = 400, maxPending = 24, maxAttempts = 6, onError }: NonNullable<VerifierOptions["registration"]>
) => {
  const queue: { sessionId: string; keyring: UserKeyring }[] = [];
  let draining: Promise<void> | undefined;
  const drain = async () => {
    for (let job = queue[0]; job; job = queue[0]) {
      for (let attempt = 1; ; attempt++) {
        try {
          await register(job.keyring);
          break;
        } catch (error) {
          if (attempt >= maxAttempts) {
            onError?.(error, job.sessionId);
            break;
          }
          await wait(Math.min(15_000, intervalMs * 2 ** attempt));
        }
      }
      queue.shift();
      if (queue.length > 0) await wait(intervalMs);
    }
    draining = undefined;
  };
  return {
    add(sessionId: string, keyring: UserKeyring) {
      if (queue.length >= maxPending) throw new RegistrationBusyError();
      queue.push({ sessionId, keyring });
      draining ??= drain();
    },
    /** Resolves once nothing is waiting. */
    idle: async () => {
      // The queue's own timers do not hold the process open; someone waiting on it does.
      const hold = setInterval(() => {}, 1_000);
      try {
        while (draining) await draining;
      } finally {
        clearInterval(hold);
      }
    },
  };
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
    registration = {},
  } = options;
  const registrar = createRegistrar(keyring => registerKeyring(indexer, keyring), registration);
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
      // The address is derived here; only the indexer needs telling, and that is queued. A buyer
      // takes about 20 seconds to prove a payment, far longer than the queue can hold a key, and
      // `payments` registers a key the indexer still does not know.
      registrar.add(sessionId, keyring);
      return { payAddress: getPayAddressFromKeyring(keyring) };
    },

    registrationsIdle: registrar.idle,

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

    async sweep(sessionId, { send, share }) {
      if (share && (share.amount <= 0n || !isValidPayAddress(share.payAddress))) {
        throw new Error("The share needs a valid Pay Address and a positive amount");
      }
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
      const shared = share ? { shared: share.amount } : {};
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
        ...(share
          ? {
              first: {
                to: { type: "AnomaAddress" as const, userPublicKeys: decodePayAddress(share.payAddress) },
                quantity: share.amount,
              },
            }
          : {}),
      }).catch(error => {
        if (error instanceof InsufficientResourcesError) return undefined;
        throw error;
      });
      if (!built) {
        return { sessionId, balance, fee: balance, net: 0n, status: "uneconomic", ...shared };
      }
      const quote = { sessionId, balance, fee: built.fee, net: built.amount, ...shared };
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
