/**
 * The gateway: outside APIs that know nothing of CrackPay, sold through this seller's paywall.
 *
 * The buyer pays this seller, privately; this server then calls the outside API with the
 * operator's own account and passes the answer back. The outside API sees this server and never
 * the buyer. Only the APIs the operator lists are served, and only by GET.
 *
 *   GATEWAY_APIS            name=baseUrl pairs, comma-separated:
 *                           binance=https://api.binance.com/api/v3
 *   GATEWAY_<NAME>_HEADER   a header to send with every call, for a key: `X-API-Key: abc`
 *   GATEWAY_<NAME>_CALLS    how many of a pack's calls one request uses. Default 1
 *   GATEWAY_<NAME>_ABOUT    a line for the catalog
 *
 * A name is lower-case letters, digits and dashes; in the other settings it is upper-cased and
 * its dashes become underscores (`open-meteo` -> GATEWAY_OPEN_METEO_CALLS).
 */

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 1_000_000;

export type GatewayApi = {
  name: string;
  base: URL;
  /** Sent with every call. Never shown to a buyer. */
  header?: [name: string, value: string];
  calls: number;
  about: string;
};

export const gatewayFromEnv = (env: Record<string, string | undefined> = process.env): GatewayApi[] =>
  (env.GATEWAY_APIS ?? "")
    .split(",")
    .map(pair => pair.trim())
    .filter(Boolean)
    .map(pair => {
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      if (at < 1 || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) {
        throw new Error(`GATEWAY_APIS: "${pair}" is not name=baseUrl, with a name of lower-case letters, digits and dashes`);
      }
      const base = new URL(pair.slice(at + 1));
      if (base.protocol !== "https:" && base.hostname !== "localhost" && base.hostname !== "127.0.0.1") {
        throw new Error(`GATEWAY_APIS: ${name} must be reached over https`);
      }
      if (base.username || base.password || base.search || base.hash) {
        throw new Error(`GATEWAY_APIS: ${name}'s address must be a plain base URL; a key goes in GATEWAY_..._HEADER`);
      }
      const setting = (suffix: string) => env[`GATEWAY_${name.toUpperCase().replaceAll("-", "_")}_${suffix}`]?.trim();
      const header = setting("HEADER");
      const colon = header?.indexOf(":") ?? -1;
      if (header && colon < 1) throw new Error(`GATEWAY_..._HEADER for ${name} must look like "Header-Name: value"`);
      const calls = Number(setting("CALLS") ?? 1);
      if (!Number.isInteger(calls) || calls < 1) throw new Error(`GATEWAY_..._CALLS for ${name} must be a whole number, 1 or more`);
      return {
        name,
        base,
        ...(header ? { header: [header.slice(0, colon).trim(), header.slice(colon + 1).trim()] as [string, string] } : {}),
        calls,
        about: (setting("ABOUT") ?? "").slice(0, 200),
      };
    });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

/** Reads a body up to the limit; undefined if it is larger. */
const readCapped = async (response: Response) => {
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

/**
 * Makes one outside call for a buyer and shapes the answer. A 5xx answer from here tells the
 * paywall to give the call back: the buyer pays for an answer, and for their own mistakes (a 400
 * or 404 from the outside API), but not for a refused key or the outside API being down.
 */
export const forward = async (
  api: Pick<GatewayApi, "base" | "header">,
  path: string,
  search: string,
  accept: string | null,
  doFetch: typeof fetch = fetch
): Promise<Response> => {
  const root = api.base.pathname.replace(/\/$/, "");
  const target = new URL(api.base.origin + root + "/" + path + search);
  // The URL parser resolves `..`; whatever it made must still sit under the listed base.
  if (target.origin !== api.base.origin || !(target.pathname + "/").startsWith(root + "/") || /[\\\0]|%5c|%2f|%00/i.test(path)) {
    return json(400, { error: "bad_path", message: "The path must stay inside the listed API." });
  }

  let upstream: Response;
  let body: Uint8Array | undefined;
  try {
    upstream = await doFetch(target, {
      headers: {
        accept: accept ?? "application/json",
        "user-agent": "crackpay-gateway",
        ...(api.header ? { [api.header[0]]: api.header[1] } : {}),
      },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await readCapped(upstream);
  } catch {
    return json(502, { error: "upstream_unreachable", message: "The outside API could not be reached. This call was not charged." });
  }
  if (body === undefined) {
    return json(502, { error: "upstream_too_large", message: "The outside API's answer is too large to pass on. This call was not charged." });
  }
  const status = upstream.status;
  // The account's side of things: a refused key, a limit, a redirect, a failure. Not passed
  // on, since such answers can describe the account.
  if (status < 200 || (status >= 300 && status < 400) || [401, 402, 403, 407, 429].includes(status) || status >= 500) {
    return json(502, { error: "upstream_refused", upstreamStatus: status, message: "The outside API did not answer the gateway. This call was not charged." });
  }
  return new Response(status === 204 || status === 205 ? null : (body as unknown as BodyInit), {
    status,
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};

export const createGateway = (apis: GatewayApi[], options: { prefix?: string; fetch?: typeof fetch } = {}) => {
  const prefix = (options.prefix ?? "/v1/gw").replace(/\/$/, "");
  const doFetch = options.fetch ?? fetch;
  const byName = new Map(apis.map(api => [api.name, api]));
  if (byName.size !== apis.length) throw new Error("GATEWAY_APIS lists a name twice");

  /** The API a path names and what follows its name, or undefined for a path that is not ours. */
  const match = (pathname: string) => {
    if (!pathname.startsWith(prefix + "/")) return undefined;
    const rest = pathname.slice(prefix.length + 1);
    const slash = rest.indexOf("/");
    const api = byName.get(slash < 0 ? rest : rest.slice(0, slash));
    return api && { api, path: slash < 0 ? "" : rest.slice(slash + 1) };
  };

  return {
    prefix,
    has: (pathname: string) => match(pathname) !== undefined,

    /** What the paywall should take from a pack for this request. */
    cost: (request: Request) => match(new URL(request.url).pathname)?.api.calls ?? 1,

    /** The free list of what is sold here. Shows where each API lives, never its key. */
    catalog: () => ({
      apis: apis.map(api => ({
        name: api.name,
        about: api.about,
        path: `${prefix}/${api.name}/`,
        callsPerRequest: api.calls,
        upstream: api.base.origin + api.base.pathname.replace(/\/$/, ""),
      })),
      note: "Add the outside API's own path and query after `path`. GET only. A request that fails on the gateway's side is not charged.",
    }),

    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const found = match(url.pathname);
      if (!found) return json(404, { error: "unknown_api" });
      if (request.method !== "GET") return json(405, { error: "get_only" });
      return forward(found.api, found.path, url.search, request.headers.get("accept"), doFetch);
    },
  };
};

export type Gateway = ReturnType<typeof createGateway>;
