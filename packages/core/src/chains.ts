import type { SupportedChainConfig } from "@anomaorg/anoma-app-sdk";
import { fromHex } from "@anomaorg/anoma-app-sdk/primitives";
import type { BackendClient, NetworkConfiguration } from "./api.ts";

/** Maps a backend network configuration to the chain config the SDK expects. */
export const toChainConfig = (
  config: NetworkConfiguration
): SupportedChainConfig => ({
  ...config,
  network: config.chain,
  // Not sent by backend 2.8; fees come from /estimate-fee instead.
  baseFee: 0,
  resourceFee: 0,
  tokens: config.tokens.map(token => ({ ...token, network: config.chain })),
  feePublicKeys: {
    authorityPublicKey: fromHex(`0x${config.feeAuthorityPk}`),
    discoveryPublicKey: fromHex(`0x${config.feeDiscoveryPk}`),
    encryptionPublicKey: fromHex(`0x${config.feeEncryptionPk}`),
    nullifierKeyCommitment: fromHex(`0x${config.feeNullifierKeyCommitment}`),
  },
});

export const fetchChains = async (
  backend: BackendClient
): Promise<SupportedChainConfig[]> =>
  (await backend.configuration()).configurations
    .filter(config => config.enabled)
    .map(toChainConfig);

export const findChain = (chains: SupportedChainConfig[], network: string) => {
  const chain = chains.find(
    c => c.network.toLowerCase() === network.toLowerCase()
  );
  if (!chain) throw new Error(`Chain "${network}" is not enabled on the backend`);
  return chain;
};

export const findTokenOnChain = (chain: SupportedChainConfig, symbol: string) => {
  const token = chain.tokens.find(
    t => t.symbol.toLowerCase() === symbol.toLowerCase()
  );
  if (!token) throw new Error(`Token "${symbol}" not found on ${chain.network}`);
  return token;
};
