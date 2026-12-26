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

/**
 * Builds signed transfer parameters, adding the protocol fee as an extra
 * output. The fee depends on the transaction's size and the transaction's size
 * on the fee, so it is re-estimated until it stops growing (as anomapay.app does).
 */
export const buildTransfer = async (args: {
  backend: BackendClient;
  chain: SupportedChainConfig;
  keyring: UserKeyring;
  resources: AppResource[];
  token: TokenRegistry;
  receivers: TransferTarget[];
}): Promise<{ parameters: Parameters; fee: bigint }> => {
  const { backend, chain, keyring, resources, token, receivers } = args;
  const builder = await TransferBuilder.init(chain.transferLogicVerifyingKey);

  const build = (fee: bigint): Parameters => {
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

  let fee = 0n;
  let parameters = build(fee);
  for (let round = 0; round < 6; round++) {
    const estimate = await backend.estimateFee(
      chain.network,
      token.address,
      parameters
    );
    const base = BigInt(estimate.baseFee);
    const percentage = BigInt(estimate.percentageFee);
    const required = base > percentage ? base : percentage;
    if (fee * 100n >= required * (100n - FEE_TOLERANCE_PERCENT)) {
      return { parameters, fee };
    }
    fee = required;
    parameters = build(fee);
  }
  throw new Error("Fee estimate did not converge");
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
