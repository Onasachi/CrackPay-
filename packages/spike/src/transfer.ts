/**
 * Spike step 3: one headless shielded transfer, timed.
 *
 *   pnpm spike:transfer --to <pay address | keyring name | 0x wallet> --amount 0.05 \
 *        [--token USDT] [--network bsc] [--from agent] [--send]
 *
 * Without --send this only builds the transaction and quotes the fee.
 * With --send it spends real funds on mainnet.
 */
import { parseArgs } from "node:util";
import {
  decodePayAddress,
  getPayAddressFromKeyring,
  getResourcesForToken,
  getUserPublicKeysFromKeyring,

  isValidPayAddress,
} from "@anomaorg/anoma-app-sdk";
import {
  BackendClient,
  buildTransfer,
  fetchChains,
  fetchUnspentResources,
  findChain,
  findTokenOnChain,
  IndexerClient,
  initAnoma,
  keyringFromSeed,
  loadOrCreateSeed,
  waitForTransaction,
} from "@crackpay/core";
import { formatUnits, isAddress, parseUnits } from "viem";

const { values } = parseArgs({
  options: {
    to: { type: "string" },
    amount: { type: "string" },
    token: { type: "string", default: "USDT" },
    network: { type: "string", default: "bsc" },
    from: { type: "string", default: "agent" },
    send: { type: "boolean", default: false },
  },
});
if (!values.to || !values.amount) {
  console.error("usage: --to <pay address | keyring name> --amount <n> [--send]");
  process.exit(1);
}

await initAnoma();
const backend = new BackendClient();
const indexer = new IndexerClient();

const sender = keyringFromSeed(loadOrCreateSeed(values.from).seed);
// A 0x address withdraws from the shielded pool to an ordinary wallet.
const evmReceiver = isAddress(values.to) ? values.to : undefined;
if (!evmReceiver && !isValidPayAddress(values.to) && !/^[a-z0-9_-]{1,32}$/i.test(values.to)) {
  console.error("--to is not a Pay Address, a 0x wallet address or a keyring name");
  process.exit(1);
}
const receiverKeys = evmReceiver
  ? undefined
  : isValidPayAddress(values.to)
    ? decodePayAddress(values.to)
    : getUserPublicKeysFromKeyring(keyringFromSeed(loadOrCreateSeed(values.to).seed));

const chains = await fetchChains(backend);
const chain = findChain(chains, values.network);
const token = findTokenOnChain(chain, values.token);
const quantity = parseUnits(values.amount, token.decimals);

const { resources } = await fetchUnspentResources(indexer, sender, chains);
const spendable = getResourcesForToken(
  token.address,
  resources.filter(r => r.chainId === chain.chainId)
);
const available = spendable.reduce((sum, r) => sum + BigInt(r.quantity), 0n);
console.log(`from  ${getPayAddressFromKeyring(sender).slice(0, 24)}…`);
console.log(
  `have  ${formatUnits(available, token.decimals)} ${token.symbol} on ${chain.network} in ${spendable.length} resources`
);

if (available < quantity) {
  console.error(
    `\nnot enough shielded ${token.symbol} to send ${values.amount}. Fund this Pay Address from anomapay.app first:\n  ${getPayAddressFromKeyring(sender)}`
  );
  process.exit(1);
}

const tBuild = performance.now();
const { parameters, fee } = await buildTransfer({
  backend,
  chain,
  keyring: sender,
  resources: spendable,
  token,
  receivers: [
    evmReceiver
      ? { type: "EvmAddress", address: evmReceiver, quantity }
      : { type: "AnomaAddress", userPublicKeys: receiverKeys!, quantity },
  ],
});
console.log(
  `send  ${values.amount} ${token.symbol} + fee ${formatUnits(fee, token.decimals)} ${token.symbol}  (${parameters.resources.length} resources, built in ${(performance.now() - tBuild).toFixed(0)} ms)`
);
console.log(
  "eta  ",
  JSON.stringify(await backend.estimateDuration(chain.network, parameters).catch(e => String(e)))
);

if (!values.send) {
  console.log("\ndry run: nothing submitted. Add --send to spend real funds.");
  process.exit(0);
}

const tSubmit = performance.now();
const { requestId } = await backend.transfer(chain.network, parameters);
console.log(`submitted ${requestId}`);
const result = await waitForTransaction(backend, requestId, {
  onStatus: r =>
    console.log(
      `  +${((performance.now() - tSubmit) / 1000).toFixed(1)}s  ${r.status}`
    ),
});
console.log(
  `\n${result.status} in ${((performance.now() - tSubmit) / 1000).toFixed(1)} s`
);
console.log(JSON.stringify(result, null, 2));
if (result.status !== "completed") process.exit(1);
