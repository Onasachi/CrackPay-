/**
 * Spike step 1: are the hosted AnomaPay services reachable without credentials,
 * and is BNB Smart Chain live on them?
 */
import { BackendClient, IndexerClient } from "@crackpay/core";

const backend = new BackendClient();
const indexer = new IndexerClient();

const [backendHealth, indexerHealth, { configurations }] = await Promise.all([
  backend.health(),
  indexer.health(),
  backend.configuration(),
]);

console.log(
  `backend  ${backend.url}\n  ${backendHealth.status}, v${backendHealth.version}, api ${backendHealth.api_version}, transactions ${backendHealth.transactions_enabled ? "enabled" : "DISABLED"}`
);
console.log(
  `indexer  ${indexer.url}\n  ${indexerHealth.status}, v${indexerHealth.version}, api ${indexerHealth.api_version}`
);

console.log("\nchains");
for (const c of configurations) {
  const progress = indexerHealth.indexing_progress.find(
    p => p.chain_id === c.chainId
  );
  const lag = progress
    ? `${progress.block_height - progress.latest_processed_block} blocks behind`
    : "NOT INDEXED";
  console.log(
    `  ${c.chain.padEnd(9)} id ${String(c.chainId).padEnd(6)} ${c.enabled ? "enabled " : "disabled"} ${c.testnet ? "testnet" : "mainnet"}  ${c.tokens.length} tokens  indexer ${lag}`
  );
}

const bsc = configurations.find(c => c.chainId === 56);
if (!bsc) {
  console.error("\nBNB Smart Chain is not configured on the backend.");
  process.exit(1);
}
console.log(`\nbsc stablecoins (forwarder ${bsc.forwarderAddress})`);
for (const t of bsc.tokens.filter(t => /^(USDT|USDC|USD1)$/.test(t.symbol))) {
  console.log(
    `  ${t.symbol.padEnd(5)} ${t.address}  ${t.decimals} decimals  fee token: ${t.feeEnabled}`
  );
}
