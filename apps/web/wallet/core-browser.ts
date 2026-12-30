/**
 * What the browser wallet uses of @crackpay/core. The package's own entry also loads seed files
 * from disk, which a browser cannot do; the bundle swaps this file in for it.
 */
import { initSdk } from "@anomaorg/anoma-app-sdk";

export * from "../../../packages/core/src/api.ts";
export * from "../../../packages/core/src/chains.ts";
export * from "../../../packages/core/src/transfer.ts";
export * from "../../../packages/core/src/wallet.ts";

let ready: Promise<void> | undefined;
export const initAnoma = (): Promise<void> =>
  (ready ??= Promise.resolve(initSdk()).then(
    () => undefined,
    error => {
      ready = undefined;
      throw error;
    }
  ));
