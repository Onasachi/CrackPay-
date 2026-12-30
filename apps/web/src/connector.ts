/**
 * The hosted CrackPay connector: an MCP server at /mcp for chat apps that connect by URL.
 *
 * It holds no keys and keeps no state. It reads a seller's offer, and once the user has paid that
 * offer from a wallet of their own, it claims the pack and makes the calls. The user's wallet is
 * never here: paying is the one step this server cannot do. (The local MCP server in
 * packages/mcp is the one that pays by itself, from a wallet on the operator's machine.)
 *
 *   CONNECTOR_SELLERS     comma-separated hosts it may call. Default: crackpay.xyz
 *   CONNECTOR_UPSTREAMS   host=baseUrl pairs, comma-separated, for a seller this server reaches
 *                         by another address (crackpay.xyz=http://crackpay-api:8402)
 *   SITE_URL              where the pay page is served. Default: https://crackpay.xyz
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

const MAX_BODY_CHARS = 50_000;
const TIMEOUT_MS = 30_000;

const list = (value: string | undefined, fallback: string) =>
  (value ?? fallback)
    .split(",")
    .map(item => item.trim().toLowerCase())
    .filter(Boolean);

export type ConnectorOptions = {
  sellers?: string[];
  upstreams?: Record<string, string>;
  siteUrl?: string;
  fetch?: typeof fetch;
};

export const connectorOptionsFromEnv = (env = process.env): ConnectorOptions => ({
  sellers: list(env.CONNECTOR_SELLERS, "crackpay.xyz"),
  upstreams: Object.fromEntries(
    list(env.CONNECTOR_UPSTREAMS, "").flatMap(pair => {
      const at = pair.indexOf("=");
      return at > 0 ? [[pair.slice(0, at), pair.slice(at + 1)]] : [];
    })
  ),
  siteUrl: env.SITE_URL ?? "https://crackpay.xyz",
});

const text = (value: unknown, isError = false) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

class RefusedError extends Error {}

export const createConnector = (options: ConnectorOptions = {}) => {
  const sellers = new Set(options.sellers ?? ["crackpay.xyz"]);
  const upstreams = options.upstreams ?? {};
  const siteUrl = (options.siteUrl ?? "https://crackpay.xyz").replace(/\/$/, "");
  const doFetch = options.fetch ?? fetch;

  /**
   * Only sellers on the list are called, and never by following a redirect: this server sits
   * inside a private network and must not be talked into fetching whatever a caller names.
   */
  const target = (raw: string) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new RefusedError("That is not a URL.");
    }
    const host = url.host.toLowerCase();
    if (!sellers.has(host)) {
      throw new RefusedError(
        `This connector only calls these sellers: ${[...sellers].join(", ")}. To pay any other CrackPay seller, run the local MCP server: ${siteUrl}/docs/agent/`
      );
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
      throw new RefusedError("The URL must use https.");
    }
    if (url.username || url.password) throw new RefusedError("The URL must not carry credentials.");
    const base = upstreams[host];
    return { resource: url.pathname, href: base ? base.replace(/\/$/, "") + url.pathname + url.search : url.href };
  };

  const request = async (raw: string, headers: Record<string, string>) => {
    const { href } = target(raw);
    const response = await doFetch(href, {
      headers: { accept: "application/json", ...headers },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = undefined;
    }
    return { response, body, json: parsed as Record<string, any> | undefined };
  };

  /** The pay page takes the offer in the URL fragment, which browsers never send to a server. */
  const payPage = (offer: Record<string, any>, pack: Record<string, any>) =>
    `${siteUrl}/pay.html#` +
    new URLSearchParams({
      to: offer.payTo,
      amount: pack.price,
      token: offer.token?.symbol ?? "",
      network: offer.network ?? "",
      calls: String(pack.calls),
      seller: offer.seller ?? "",
      expires: offer.expiresAt ?? "",
      // Never the session ID: whoever holds it can claim the pack, and links get shared.
    }).toString();

  const describeOffer = (offer: Record<string, any>) => ({
    seller: offer.seller,
    sessionId: offer.sessionId,
    payTo: offer.payTo,
    token: offer.token?.symbol,
    network: offer.network,
    expiresAt: offer.expiresAt,
    packs: (offer.packs ?? []).map((pack: Record<string, any>) => ({
      id: pack.id,
      calls: pack.calls,
      price: pack.price,
      payPage: payPage(offer, pack),
    })),
    howToPay:
      "The user pays exactly one pack's price to payTo with a shielded transfer from their own AnomaPay wallet (anomapay.app). The payPage link shows the amount and address to copy. This connector holds no wallet and cannot pay. A payment takes about 20 seconds to confirm. Then call `call` with this sessionId.",
  });

  const build = () => {
    const server = new McpServer(
      { name: "crackpay", version: "0.1.0" },
      {
        instructions:
          "CrackPay lets an API charge per pack of calls, paid privately through AnomaPay's shielded pool on BNB Smart Chain. This hosted connector holds no wallet. Flow: (1) `quote` a URL to get an offer; (2) show the user the pack price and the payPage link, and wait for them to say they have paid from their own AnomaPay wallet; (3) `call` the URL with the offer's sessionId; (4) keep the `token` that comes back and pass it to later `call`s until the pack runs out. Never tell the user a payment was made: only they can make it. Prices are real USDT.",
      }
    );

    server.registerTool(
      "quote",
      {
        title: "Quote a paid API",
        description:
          "Asks a CrackPay seller what a URL costs. Returns the packs on sale, a shielded Pay Address made for this purchase, a session ID, and a link to a page the user can pay from. Spends nothing; each quote opens a new offer that lasts 10 minutes.",
        inputSchema: { url: z.string().describe("The paid API URL, e.g. https://crackpay.xyz/v1/price/BNB") },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async ({ url }) => {
        try {
          const { response, json } = await request(url, {});
          if (response.status === 402 && json?.offer) return text({ paywalled: true, ...describeOffer(json.offer) });
          if (response.ok) return text({ paywalled: false, note: "This URL answered without payment." });
          return text({ error: json?.error ?? "unexpected_response", status: response.status, message: json?.message }, true);
        } catch (error) {
          return failure(error);
        }
      }
    );

    server.registerTool(
      "call",
      {
        title: "Call a paid API",
        description:
          "Calls a CrackPay seller's URL on a pack the user has paid for. Pass the sessionId from `quote` for the first call after paying; pass the token returned by an earlier call for the rest. Returns the API's answer, the calls left, and a token for later calls. If the payment has not been seen yet it says so: wait a few seconds and call again with the same sessionId.",
        inputSchema: {
          url: z.string().describe("The paid API URL"),
          sessionId: z.string().optional().describe("The session ID from `quote`, for the first call after paying"),
          token: z.string().optional().describe("The token an earlier `call` returned"),
        },
        annotations: { openWorldHint: true },
      },
      async ({ url, sessionId, token }) => {
        try {
          if (!sessionId && !token) {
            return text({ error: "missing_credentials", message: "Pass the sessionId from `quote`, or the token from an earlier call." }, true);
          }
          const headers: Record<string, string> = token
            ? { authorization: `CrackPay ${token}` }
            : { "x-crackpay-session": sessionId! };
          const { response, body, json } = await request(url, headers);
          if (response.status === 402) {
            const reason = json?.error ?? "payment_required";
            if (reason === "payment_pending") {
              return text({
                status: "payment_pending",
                message: "The seller has not seen a payment for this session yet. A shielded payment takes about 20 seconds after the user sends it. Call again with the same sessionId. If the user has not paid yet, they still need to.",
              });
            }
            return text({
              status: reason,
              message: json?.message,
              ...(json?.offer ? { newOffer: describeOffer(json.offer) } : {}),
              note:
                reason === "pack_exhausted"
                  ? "The pack is used up. A new offer is attached; the user must pay again to continue."
                  : "These credentials were not accepted. A new offer is attached if the seller sent one.",
            });
          }
          const issued = response.headers.get("x-crackpay-token");
          const remaining = response.headers.get("x-crackpay-calls-remaining");
          return text({
            status: response.status,
            callsRemaining: remaining === null ? undefined : Number(remaining),
            ...(issued ? { token: issued, tokenNote: "Pass this token to later calls. It lasts one hour; after that pass the sessionId again." } : {}),
            body: body.length > MAX_BODY_CHARS ? body.slice(0, MAX_BODY_CHARS) + "\n[cut]" : body,
          }, !response.ok);
        } catch (error) {
          return failure(error);
        }
      }
    );
    return server;
  };

  const failure = (error: unknown) =>
    error instanceof RefusedError
      ? text({ error: "refused", message: error.message }, true)
      : text({ error: "seller_unreachable", message: "The seller could not be reached. Nothing was spent. Try again shortly." }, true);

  return {
    /** Answers one MCP request. Stateless: a fresh server per request, nothing kept between them. */
    async handle(req: Request): Promise<Response> {
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      const server = build();
      await server.connect(transport);
      try {
        return await transport.handleRequest(req);
      } finally {
        void server.close();
      }
    },
  };
};
