import {
  getUserPublicKeysFromKeyring,
  ParametersDraftResolver,
  PayloadBuilder,
  TransferBuilder,
  type AppResource,
  type Parameters,
  type Receiver,
  type SupportedChainConfig,
  type TokenRegistry,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import type { BackendClient, TransactionResult } from "./api.ts";

/** The backend tolerates the fee drifting this much between estimate and submit. */
const FEE_TOLERANCE_PERCENT = 5n;

export type TransferTarget = Receiver extends infer R
  ? R extends Receiver
    ? Omit<R, "token">
    : never
  : never;

type TransferArgs = {
  backend: BackendClient;
  chain: SupportedChainConfig;
  keyring: UserKeyring;
  resources: AppResource[];
  token: TokenRegistry;
};

/** A function that builds and signs the transfer for a given fee. */
const builderFor = async (
  { chain, keyring, resources, token }: TransferArgs,
  receivers: TransferTarget[]
) => {
  const builder = await TransferBuilder.init(chain.transferLogicVerifyingKey);
  return (fee: bigint): Parameters => {
    const resolver = new ParametersDraftResolver(
      builder,
      getUserPublicKeysFromKeyring(keyring),
      keyring.nullifierKeyPair.nk,
      chain
    );
    for (const receiver of receivers) {
      resolver.addReceiver({ ...receiver, token } as Receiver);
    }
    resolver.addReceiver({
      type: "AnomaAddress",
      userPublicKeys: chain.feePublicKeys,
      quantity: fee,
      token,
    });
    return new PayloadBuilder(resolver.build(resources))
      .withAuthorization(keyring.authorityKeyPair.privateKey)
      .build();
  };
};

/** The fee the backend wants for these parameters, in the token's smallest unit. */
const requiredFee = async (
  { backend, chain, token }: TransferArgs,
  parameters: Parameters
) => {
  const estimate = await backend.estimateFee(chain.network, token.address, parameters);
  const base = BigInt(estimate.baseFee);
  const percentage = BigInt(estimate.percentageFee);
  return base > percentage ? base : percentage;
};

/** Whether a fee already in the transaction is close enough to the estimate. */
const covers = (fee: bigint, required: bigint) =>
  fee * 100n >= required * (100n - FEE_TOLERANCE_PERCENT);

/**
 * Builds signed transfer parameters, adding the protocol fee as an extra
 * output. The fee depends on the transaction's size and the transaction's size
 * on the fee, so it is re-estimated until it stops growing (as anomapay.app does).
 */
export const buildTransfer = async (
  args: TransferArgs & { receivers: TransferTarget[] }
): Promise<{ parameters: Parameters; fee: bigint }> => {
  const build = await builderFor(args, args.receivers);
  let fee = 0n;
  let parameters = build(fee);
  for (let round = 0; round < 6; round++) {
    const required = await requiredFee(args, parameters);
    if (covers(fee, required)) return { parameters, fee };
    fee = required;
    parameters = build(fee);
  }
  throw new Error("Fee estimate did not converge");
};

type SweepTarget = TransferTarget extends infer T
  ? T extends unknown
    ? Omit<T, "quantity">
    : never
  : never;

/**
 * Builds a transfer that empties `resources` into one receiver: everything
 * minus the fee, with no change left behind. The fee quote drifts with the
 * token's price, so the sweep pays 2% over the quote to stay inside the
 * backend's tolerance. Returns undefined when the fee would eat the balance.
 *
 * With `first`, a fixed amount goes to another receiver in the same transfer and
 * `to` gets the rest: the fee comes out of `to`'s part, never out of `first`'s.
 * Undefined, too, when nothing would be left for `to`.
 */
export const buildSweep = async (
  args: TransferArgs & {
    to: SweepTarget;
    first?: { to: SweepTarget; quantity: bigint };
  }
): Promise<{ parameters: Parameters; fee: bigint; amount: bigint } | undefined> => {
  const total = args.resources.reduce((sum, r) => sum + BigInt(r.quantity), 0n);
  const fixed = args.first?.quantity ?? 0n;
  const withMargin = (fee: bigint) => (fee * 102n) / 100n;
  const buildFor = async (fee: bigint) => {
    const amount = total - fixed - fee;
    if (amount <= 0n) return undefined;
    const build = await builderFor(args, [
      ...(args.first ? [{ ...args.first.to, quantity: fixed } as TransferTarget] : []),
      { ...args.to, quantity: amount } as TransferTarget,
    ]);
    return { parameters: build(fee), fee, amount };
  };

  // Price the sweep's own shape: start from half the balance as a stand-in fee.
  let candidate = await buildFor((total - fixed) / 2n);
  for (let round = 0; candidate && round < 4; round++) {
    const required = await requiredFee(args, candidate.parameters);
    const settled = covers(candidate.fee, required) && candidate.fee <= withMargin(required);
    if (settled) return candidate;
    candidate = await buildFor(withMargin(required));
  }
  if (!candidate) return undefined;
  throw new Error("Sweep fee did not settle");
};

const TERMINAL = new Set(["completed", "failed"]);

/** Polls a submitted transaction until the backend reports it done or failed. */
export const waitForTransaction = async (
  backend: BackendClient,
  id: string,
  options: {
    intervalMs?: number;
    timeoutMs?: number;
    onStatus?: (result: TransactionResult) => void;
  } = {}
): Promise<TransactionResult> => {
  const { intervalMs = 2_000, timeoutMs = 10 * 60_000, onStatus } = options;
  const deadline = Date.now() + timeoutMs;
  let last: string | undefined;
  for (;;) {
    const result = await backend.transactionResult(id);
    if (result.status !== last) {
      last = result.status;
      onStatus?.(result);
    }
    if (result.status && TERMINAL.has(result.status)) return result;
    if (Date.now() > deadline) {
      throw new Error(`Transaction ${id} still "${last}" after ${timeoutMs} ms`);
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
};
