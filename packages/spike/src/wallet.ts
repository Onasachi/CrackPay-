/**
 * Spike step 2: a headless keyring. Creates (or reloads) a seed, derives the
 * Pay Address, registers with the indexer and reads the shielded balance.
 *
 *   pnpm spike:wallet            # the "agent" keyring
 *   pnpm spike:wallet seller     # any other named keyring
 */
import { getPayAddressFromKeyring } from "@anomaorg/anoma-app-sdk";
import {
  BackendClient,
  balancesOf,
  fetchChains,
  fetchUnspentResources,
  IndexerClient,
  initAnoma,
  keyringFromSeed,
  loadOrCreateSeed,
} from "@crackpay/core";

const name = process.argv[2] ?? "agent";

const t0 = performance.now();
await initAnoma();
const tInit = performance.now();

const { seed, created, path } = loadOrCreateSeed(name);
const keyring = keyringFromSeed(seed);
console.log(`keyring "${name}" ${created ? "created" : "loaded"}: ${path}`);
console.log(`pay address:\n  ${getPayAddressFromKeyring(keyring)}`);

const backend = new BackendClient();
const indexer = new IndexerClient();

const chains = await fetchChains(backend);
const tFetch = performance.now();
const { resources, registered } = await fetchUnspentResources(
  indexer,
  keyring,
  chains
);
const tDone = performance.now();

console.log(
  registered
    ? "indexer: discovery key registered just now"
    : "indexer: discovery key already registered"
);

const balances = balancesOf(resources, chains);
console.log(`\nshielded balance (${resources.length} unspent resources)`);
if (balances.length === 0) console.log("  empty");
for (const { token, formatted } of balances) {
  console.log(`  ${formatted} ${token.symbol} on ${token.network}`);
}

console.log(
  `\ntimings: wasm init ${(tInit - t0).toFixed(0)} ms, resources ${(tDone - tFetch).toFixed(0)} ms`
);
