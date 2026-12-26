import {
  aggregateTokenBalances,
  attachNullifiers,
  calculateLabelRef,
  deserializeResourcesPayload,
  NullifierKey,
  pickNonEphemeralResources,
  type AppResource,
  type EncryptedResource,
  type SupportedChainConfig,
  type TokenRegistry,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import {
  fromHex,
  normalizeHex,
  toBase64,
  toHex,
} from "@anomaorg/anoma-app-sdk/primitives";
import { isAddressEqual } from "viem";
import { ResponseError, type IndexerClient } from "./api.ts";

/** Registers the keyring's discovery key with the indexer. Idempotent. */
export const registerKeyring = (indexer: IndexerClient, keyring: UserKeyring) =>
  indexer.addKeys({
    public_key: toHex(keyring.discoveryKeyPair.publicKey),
    secret_key: toHex(keyring.discoveryKeyPair.privateKey),
  });

const isUnknownKey = (error: unknown) =>
  error instanceof ResponseError &&
  (error.status === 401 || error.status === 404);

/**
 * Fetches the keyring's encrypted resources. The indexer only answers for
 * discovery keys it knows: an unknown key (401, or 404 on older indexers) is
 * registered and retried. A key registered a moment ago can still be unknown
 * while the indexer picks it up, which reads as "no resources yet".
 */
export const fetchEncryptedResources = async (
  indexer: IndexerClient,
  keyring: UserKeyring
): Promise<{ resources: EncryptedResource[]; registered: boolean }> => {
  const key = toHex(keyring.discoveryKeyPair.privateKey);
  let registered = false;
  const response = await indexer.resources(key).catch(async error => {
    if (!isUnknownKey(error)) throw error;
    await registerKeyring(indexer, keyring);
    registered = true;
    return indexer.resources(key).catch(retryError => {
      if (!isUnknownKey(retryError)) throw retryError;
      return { resources: [] };
    });
  });
  return {
    registered,
    resources: response.resources.flatMap(item =>
      item.resources.map(r => ({
        payload: `0x${normalizeHex(r.resource_payload.blob)}` as const,
        transactionHash: r.transaction_hash,
        transactionTimestamp: r.transaction_timestamp,
        chainId: item.chain,
      }))
    ),
  };
};

export type OwnedResource = AppResource & {
  transactionHash: string;
  transactionTimestamp: number;
  /** Already consumed on chain (spent, or swept elsewhere). */
  spent: boolean;
};

/**
 * Decrypts every persistent resource the indexer holds for the keyring, spent
 * or not. Resources on chains the backend does not serve are dropped.
 */
export const fetchOwnedResources = async (
  indexer: IndexerClient,
  keyring: UserKeyring,
  chains: SupportedChainConfig[]
): Promise<{ resources: OwnedResource[]; registered: boolean }> => {
  const { resources: encrypted, registered } = await fetchEncryptedResources(
    indexer,
    keyring
  );
  if (encrypted.length === 0) return { resources: [], registered };

  const decrypted = await deserializeResourcesPayload(
    keyring.encryptionKeyPair.privateKey,
    encrypted
  );
  const owned = attachNullifiers(
    pickNonEphemeralResources(decrypted),
    new NullifierKey(keyring.nullifierKeyPair.nk)
  );
  if (owned.length === 0) return { resources: [], registered };

  const spent = new Set(
    (
      await indexer.nullifyingTransactions(owned.map(r => r.nullifierHex))
    ).flatMap(tx => tx.nullifiers.map(n => normalizeHex(n.tag)))
  );
  const chainById = new Map(chains.map(chain => [chain.chainId, chain]));

  const resources = owned.flatMap((r): OwnedResource[] => {
    const chain = chainById.get(r.chainId);
    if (!chain) return [];
    return [
      {
        ...r.encoded,
        chainId: r.chainId,
        network: chain.network,
        erc20TokenAddress: r.erc20TokenAddress,
        forwarder: r.forwarder,
        transactionHash: r.transactionHash,
        transactionTimestamp: r.transactionTimestamp,
        spent: spent.has(normalizeHex(r.nullifierHex)),
      },
    ];
  });
  return { resources, registered };
};

/** The keyring's spendable resources. */
export const fetchUnspentResources = async (
  indexer: IndexerClient,
  keyring: UserKeyring,
  chains: SupportedChainConfig[]
): Promise<{ resources: OwnedResource[]; registered: boolean }> => {
  const { resources, registered } = await fetchOwnedResources(
    indexer,
    keyring,
    chains
  );
  return { resources: resources.filter(r => !r.spent), registered };
};

/**
 * Whether a decrypted resource is a real payment of `token` that only
 * `keyring` can spend.
 *
 * The token and forwarder the indexer payload names are claims by whoever
 * built the transaction. What the chain proved is the resource itself, so the
 * claims are checked against it:
 *  - `logicRef` is the transfer logic, so the resource is backed by tokens
 *    held in the forwarder and not a free-to-mint resource of another kind;
 *  - `labelRef` commits to this forwarder and this token;
 *  - `nkCommitment` is the keyring's, so the payer cannot spend it back.
 */
export const isPaymentTo = (
  resource: OwnedResource,
  keyring: UserKeyring,
  chain: SupportedChainConfig,
  token: TokenRegistry
): boolean => {
  if (resource.isEphemeral || resource.chainId !== chain.chainId) return false;
  if (!isAddressEqual(resource.forwarder, chain.forwarderAddress)) return false;
  if (!isAddressEqual(resource.erc20TokenAddress, token.address)) return false;
  const hexToB64 = (hex: string) =>
    toBase64(fromHex(`0x${normalizeHex(hex)}`));
  return (
    resource.logicRef === hexToB64(chain.transferLogicVerifyingKey) &&
    resource.labelRef ===
      hexToB64(calculateLabelRef(chain.forwarderAddress, token.address).toHex()) &&
    resource.nkCommitment === toBase64(keyring.nullifierKeyPair.cnk)
  );
};

/** Per-token shielded balances, in token units (no USD prices). */
export const balancesOf = (
  resources: AppResource[],
  chains: SupportedChainConfig[]
) =>
  Object.values(
    aggregateTokenBalances(
      resources,
      chains.flatMap(chain => chain.tokens),
      {}
    ).balancesPerToken
  );
