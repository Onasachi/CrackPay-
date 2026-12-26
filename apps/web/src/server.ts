/**
 * The CrackPay website: landing page, docs, and a playground that drives a
 * real agent against the demo API.
 *
 * The playground agent spends real funds, so what visitors can cost is bounded
 * twice: by the agent's own spending caps, and by request rate limits here.
 *
 *   PORT                        default 8400
 *   DEMO_API_URL                default http://localhost:8402
 *   CRACKPAY_AGENT              keyring the playground pays from, default "agent"
 *   PLAYGROUND_MAX_PACK_PRICE   default 0.25
 *   PLAYGROUND_DAILY_LIMIT      default 0.60 (two starter packs a day)
 *   TRUSTED_PROXY_IPS           proxies believed about who is asking, comma-separated
 *   ALLOWED_ORIGINS             other sites whose pages may call the API, comma-separated
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  anomaWallet,
  createClient,
  InsufficientFundsError,
  Ledger,
  PaymentFailedError,
  PaymentPendingError,
  SpendingRefusedError,
  type ClientEvent,
} from "@crackpay/client";
import { Header, initAnoma, keyDir, keyringFromSeed, loadOrCreateSeed } from "@crackpay/core";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";

const env = process.env;
const demoApi = new URL(env.DEMO_API_URL ?? "http://localhost:8402");
const agentName = env.CRACKPAY_AGENT ?? "agent";
const caps = {
  maxPackPrice: env.PLAYGROUND_MAX_PACK_PRICE ?? "0.25",
  dailyLimit: env.PLAYGROUND_DAILY_LIMIT ?? "0.60",
  // The playground agent buys from the demo API and nowhere else.
  allowedSellers: [demoApi.host],
};

await initAnoma();
const listeners = new Set<(event: ClientEvent) => void>();
const client = createClient({
  wallet: anomaWallet(keyringFromSeed(loadOrCreateSeed(agentName).seed)),
  caps,
  ledger: new Ledger(join(dirname(keyDir()), "agents", agentName, "ledger.json")),
  onEvent: event => listeners.forEach(listener => listener(event)),
});

/** Fixed-window request limiter, per key. */
const limiter = (max: number, windowMs: number) => {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (key: string) => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (hits.size > 10_000) hits.clear();
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    return ++entry.count <= max;
  };
};
const perVisitor = limiter(12, 60_000);
const everyone = limiter(120, 60_000);
// Each unpaid request opens a session at the seller, so these are scarcer.
const offersPerVisitor = limiter(4, 60_000);

const app = new Hono();

const list = (value: string | undefined) =>
  (value ?? "").split(",").map(v => v.trim()).filter(Boolean);
const trustedProxies = new Set(list(env.TRUSTED_PROXY_IPS));
const allowedOrigins = list(env.ALLOWED_ORIGINS);

/**
 * Who is asking, for the rate limits. X-Forwarded-For is believed only from a
 * trusted proxy, and then only the last entry: the one that proxy added.
 */
const visitor = (c: Context) => {
  const peer = (getConnInfo(c).remote.address ?? "unknown").replace(/^::ffff:/, "");
  if (!trustedProxies.has(peer)) return peer;
  return c.req.header("x-forwarded-for")?.split(",").pop()?.trim() || peer;
};

app.get("/healthz", c => c.text("ok"));
if (allowedOrigins.length) {
  app.use("/api/*", cors({ origin: allowedOrigins, allowMethods: ["GET", "POST"] }));
}

const priceUrl = (symbol: unknown) => {
  const clean = String(symbol ?? "BNB").toUpperCase();
  if (!/^[A-Z0-9]{1,10}$/.test(clean)) return undefined;
  return new URL(`/v1/price/${clean}`, demoApi);
};

app.get("/api/playground/status", async c => {
  try {
    const [wallet, report] = await Promise.all([client.walletStatus(), client.report()]);
    const balance = wallet.balances.find(
      b => b.symbol === wallet.paysIn.token && b.network === wallet.paysIn.network
    );
    return c.json({
      demoApi: demoApi.origin,
      token: wallet.paysIn.token,
      network: wallet.paysIn.network,
      balance: balance?.formatted ?? "0",
      caps: { maxPackPrice: caps.maxPackPrice, dailyLimit: caps.dailyLimit },
      last24h: report.last24h,
      purchases: report.purchases
        .slice(-8)
        .reverse()
        .map(p => ({
          at: p.at,
          pack: p.pack,
          calls: p.calls,
          price: p.price,
          fee: p.fee,
          status: p.status,
          callsRemaining: p.callsRemaining,
          transactionHash: p.transactionHash,
        })),
    });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
  }
});

/** What any client sees with no payment: the seller's real 402 and its offer. */
app.post("/api/playground/unpaid", async c => {
  if (!offersPerVisitor(visitor(c)) || !everyone("all")) {
    return c.json({ error: "Slow down: a few of these per minute." }, 429);
  }
  const { symbol } = (await c.req.json().catch(() => ({}))) as { symbol?: string };
  const url = priceUrl(symbol);
  if (!url) return c.json({ error: "Symbols are 1 to 10 letters or digits." }, 400);
  const started = performance.now();
  try {
    const response = await fetch(url);
    return c.json({
      request: `GET ${url.pathname}`,
      status: response.status,
      wwwAuthenticate: response.headers.get("www-authenticate"),
      body: await response.json().catch(() => null),
      ms: Math.round(performance.now() - started),
    });
  } catch (error) {
    return c.json({ error: `Demo API unreachable: ${(error as Error).message}` }, 502);
  }
});

/**
 * A paid call through the real client, streamed as newline-delimited JSON so
 * the page can show each step of a purchase as it happens.
 */
app.post("/api/playground/call", async c => {
  if (!perVisitor(visitor(c)) || !everyone("all")) {
    return c.json({ error: "Slow down: about a dozen calls per minute." }, 429);
  }
  const { symbol } = (await c.req.json().catch(() => ({}))) as { symbol?: string };
  const url = priceUrl(symbol);
  if (!url) return c.json({ error: "Symbols are 1 to 10 letters or digits." }, 400);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const started = performance.now();
      const emit = (line: Record<string, unknown>) =>
        controller.enqueue(
          encoder.encode(
            `${JSON.stringify({ ...line, t: Math.round(performance.now() - started) })}\n`
          )
        );
      let paid: Record<string, unknown> | false = false;
      const listener = (event: ClientEvent) => {
        if (event.type === "offer") {
          emit({
            type: "offer",
            seller: event.offer.seller,
            packs: event.offer.packs.map(p => ({ id: p.id, calls: p.calls, price: p.price })),
          });
        } else if (event.type === "paying") {
          emit({
            type: "paying",
            pack: event.pack.id,
            price: event.pack.price,
            fee: event.fee,
            etaSeconds: event.etaSeconds,
          });
        } else if (event.type === "paid") {
          paid = { transactionHash: event.purchase.transactionHash, pack: event.purchase.packId };
          emit({ type: "paid", ...paid });
        } else {
          emit({ type: "claiming" });
        }
      };
      listeners.add(listener);
      emit({ type: "request", request: `GET ${url.pathname}` });
      try {
        const response = await client.fetch(url);
        const remaining = response.headers.get(Header.remaining);
        emit({
          type: "result",
          status: response.status,
          paid: paid !== false,
          callsRemaining: remaining === null ? null : Number(remaining),
          body: await response.json().catch(() => null),
        });
      } catch (error) {
        if (error instanceof SpendingRefusedError) {
          emit({ type: "refused", rule: error.rule, reason: error.message });
        } else if (error instanceof InsufficientFundsError) {
          emit({ type: "error", reason: "The playground wallet is out of funds." });
        } else if (error instanceof PaymentPendingError || error instanceof PaymentFailedError) {
          emit({ type: "error", reason: error.message });
        } else {
          emit({ type: "error", reason: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        listeners.delete(listener);
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
});

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "../public");
app.get("/docs", c => c.redirect("/docs.html"));
app.get("/playground", c => c.redirect("/playground.html"));
app.use("/*", serveStatic({ root: publicDir, rewriteRequestPath: path => (path === "/" ? "/index.html" : path) }));

const port = Number(env.PORT ?? 8400);
serve({ fetch: app.fetch, port }, () => {
  console.log(
    `web on http://localhost:${port}  (playground agent "${agentName}", max ${caps.maxPackPrice}/pack, ${caps.dailyLimit}/day, buying from ${demoApi.host})`
  );
  client
    .walletStatus()
    .then(w => console.log(`to fund the playground, send USDT on BSC to this Pay Address: ${w.payAddress}`))
    .catch(() => console.log("could not read the playground wallet yet"));
});
