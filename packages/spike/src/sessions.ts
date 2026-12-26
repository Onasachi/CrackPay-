/**
 * Spike step 4: how fast can a seller open per-session receiving keyrings?
 * Derives N session keyrings from the seller's master seed, registers each
 * with the indexer and checks it is queryable straight away.
 *
 *   pnpm spike:sessions [count=5]
 */
import { randomUUID } from "node:crypto";
import { getPayAddressFromKeyring } from "@anomaorg/anoma-app-sdk";
import { toHex } from "@anomaorg/anoma-app-sdk/primitives";
import {
  IndexerClient,
  initAnoma,
  loadOrCreateSeed,
  registerKeyring,
  sessionKeyring,
} from "@crackpay/core";

const count = Number(process.argv[2] ?? 5);
await initAnoma();
const indexer = new IndexerClient();
const { seed } = loadOrCreateSeed("seller");

const timings: number[] = [];
for (let i = 0; i < count; i++) {
  const sessionId = randomUUID();
  const t0 = performance.now();
  const keyring = sessionKeyring(seed, sessionId);
  const tDerive = performance.now();
  await registerKeyring(indexer, keyring);
  const tRegister = performance.now();
  const { resources } = await indexer.resources(
    toHex(keyring.discoveryKeyPair.privateKey)
  );
  const tQuery = performance.now();
  timings.push(tRegister - tDerive);
  console.log(
    `${sessionId}  derive ${(tDerive - t0).toFixed(1)} ms  register ${(tRegister - tDerive).toFixed(0)} ms  first query ${(tQuery - tRegister).toFixed(0)} ms (${resources.length} resources)  ${getPayAddressFromKeyring(keyring).slice(0, 12)}…`
  );
}
const sorted = [...timings].sort((a, b) => a - b);
console.log(
  `\nregister: median ${sorted[Math.floor(sorted.length / 2)]!.toFixed(0)} ms, max ${sorted.at(-1)!.toFixed(0)} ms over ${count} sessions`
);
