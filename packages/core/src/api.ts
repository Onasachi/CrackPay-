/**
 * HTTP clients for AnomaPay's hosted backend and indexer.
 *
 * @anomaorg/anoma-app-sdk dropped its `./api` entry point in v1.0, so these are
 * written against the v2 wire format that anomapay.app itself speaks (backend
 * 2.8.x, indexer "galileo" 2.1.x). Both services answer without credentials.
 */
import type { FeeResponse, Parameters, UUID } from "@anomaorg/anoma-app-sdk";
import { bigIntReplacer } from "@anomaorg/anoma-app-sdk/primitives";
import type { Address, Hex } from "viem";

export const DEFAULT_BACKEND_URL = "https://pay.v2.prod.heliax.app";
export const DEFAULT_INDEXER_URL = "https://galileo.v2.prod.heliax.app";

export class ResponseError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown
  ) {
    super(message);
    this.name = "ResponseError";
  }
}

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const NEVER_CONNECTED = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
]);
const neverConnected = (error: unknown) =>
  NEVER_CONNECTED.has(
    String((error as { cause?: { code?: unknown } })?.cause?.code)
  );

class ApiClient {
  constructor(readonly url: string) {}

  protected async request<T>(
    method: "GET" | "POST",
    path: string,
    options: { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<T> {
    const send = () =>
      fetch(`${this.url}${path}`, {
        method,
        headers: {
          ...(options.body === undefined
            ? {}
            : { "Content-Type": "application/json" }),
          ...options.headers,
        },
        body:
          options.body === undefined
            ? undefined
            : JSON.stringify(options.body, bigIntReplacer),
        signal: AbortSignal.timeout(30_000),
      });
    // The hosted services drop the odd connection attempt. A request that
    // never connected was never received, so it is safe to send again,
    // whatever its method.
    let response: Response | undefined;
    for (let attempt = 1; !response; attempt++) {
      response = await send().catch(error => {
        if (attempt >= 3 || !neverConnected(error)) throw error;
        return undefined;
      });
    }
    const body = await readBody(response);
    if (!response.ok) {
      throw new ResponseError(
        `${method} ${path} failed: ${response.status} ${response.statusText}`,
        response.status,
        body
      );
    }
    return body as T;
  }
}

/* ---------------------------------- indexer --------------------------------- */

export type IndexerHealth = {
  status: string;
  version: string;
  service: string;
  api_version: string;
  indexed_chains: { chain_id: number; last_block: number }[];
  indexing_progress: {
    chain_id: number;
    block_height: number;
    latest_processed_block: number;
  }[];
};

export type IndexerResource = {
  resource_payload: { blob: string };
  transaction_hash: string;
  transaction_timestamp: number;
};

export type IndexerResourcesResponse = {
  resources: { chain: number; resources: IndexerResource[] }[];
};

export type NullifyingTransactionsResponse = {
  chain_id: number;
  nullifiers: { tag: string; transaction_hash: string; timestamp: number }[];
}[];

export class IndexerClient extends ApiClient {
  constructor(url: string = DEFAULT_INDEXER_URL) {
    super(url);
  }

  health() {
    return this.request<IndexerHealth>("GET", "/health");
  }

  /**
   * Registers a discovery key pair so the indexer starts scanning for it.
   * The indexer needs the discovery *private* key: it can then see which
   * resources are addressed to this keyring, but cannot decrypt or spend them.
   */
  addKeys(keypair: { public_key: Hex; secret_key: Hex }) {
    return this.request<unknown>("POST", "/add_key", { body: keypair });
  }

  syncStatus(discoveryPrivateKey: Hex) {
    return this.request<unknown>("GET", "/sync-status", {
      headers: { "x-discovery-key": discoveryPrivateKey },
    });
  }

  /** Every encrypted resource the indexer has found for this discovery key. */
  resources(discoveryPrivateKey: Hex) {
    return this.request<IndexerResourcesResponse>("GET", "/tags", {
      headers: { "x-discovery-key": discoveryPrivateKey },
    });
  }

  /** The subset of `nullifiers` already consumed on chain. */
  nullifyingTransactions(nullifiers: string[]) {
    return this.request<NullifyingTransactionsResponse>(
      "POST",
      "/nullifying-transactions",
      { body: { nullifiers } }
    );
  }
}

/* ---------------------------------- backend --------------------------------- */

export type BackendHealth = {
  status: string;
  version: string;
  service: string;
  api_version: string;
  transactions_enabled: boolean;
};

export type BackendToken = {
  symbol: string;
  name: string;
  decimals: number;
  address: Address;
  feeEnabled: boolean;
  kind?: string;
};

export type NetworkConfiguration = {
  chain: string;
  chainId: number;
  caip2ChainId: string;
  enabled: boolean;
  testnet: boolean;
  protocolAdapterAddress: Address;
  trivialLogicVerifyingKey: string;
  transferLogicVerifyingKey: string;
  forwarderAddress: Address;
  percentageFee: number;
  feeDiscoveryPk: string;
  feeEncryptionPk: string;
  feeAuthorityPk: string;
  feeNullifierKeyCommitment: string;
  genericCallForwarderAddress: Address;
  genericCallLogicVerifyingKey: string;
  tokens: BackendToken[];
  settings?: { maxResources?: number };
};

/** Seen in order on a successful transfer: proofGeneration, then completed. */
export type TransactionResult = {
  requestId: string;
  status: "proofGeneration" | "completed" | "failed" | (string & {});
  /** The on-chain transaction, set once the transfer has completed. */
  transactionHash: string | null;
  error?: string;
};

/** The backend takes resource fields in snake_case. */
const formatParameters = (parameters: Parameters) => {
  const snake = (key: string) =>
    key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`).replace(/^_/, "");
  const formatResource = (resource: object) =>
    Object.fromEntries(
      Object.entries(resource).map(([key, value]) => [snake(key), value])
    );
  const format = <T extends { resource: object }>({ resource, ...rest }: T) => ({
    ...rest,
    resource: formatResource(resource),
  });
  return {
    resources: parameters.resources.map(entry =>
      "consumed" in entry
        ? { consumed: format(entry.consumed) }
        : { created: format(entry.created) }
    ),
  };
};

export class BackendClient extends ApiClient {
  constructor(url: string = DEFAULT_BACKEND_URL) {
    super(url);
  }

  health() {
    return this.request<BackendHealth>("GET", "/health");
  }

  configuration() {
    return this.request<{ configurations: NetworkConfiguration[] }>(
      "GET",
      "/configuration/all"
    );
  }

  estimateFee(network: string, feeToken: Address, transaction: Parameters) {
    return this.request<FeeResponse>(
      "POST",
      `/transactions/${network}/estimate-fee`,
      { body: { feeToken, transaction: formatParameters(transaction) } }
    );
  }

  estimateDuration(network: string, transaction: Parameters) {
    return this.request<unknown>(
      "POST",
      `/transactions/${network}/estimate-duration`,
      { body: formatParameters(transaction) }
    );
  }

  /** Submits a transaction for proving. Follow it with `transactionResult(requestId)`. */
  transfer(network: string, transaction: Parameters) {
    return this.request<{ requestId: string }>(
      "POST",
      `/transactions/${network}`,
      { body: formatParameters(transaction) }
    );
  }

  transactionResult(id: UUID | string) {
    return this.request<TransactionResult>("GET", `/transactions/${id}`);
  }
}
