/** The gateway behind the real paywall and router, with a pretend chain and a pretend outside API. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPaywall, MemorySessionStore } from "@crackpay/server";
import type { PaymentVerifier } from "@crackpay/verifier";
import { Hono } from "hono";
import { createGateway, gatewayFromEnv } from "../src/gateway.ts";

const setup = (outside: () => Response) => {
  const paid = new Map<string, bigint>();
  const verifier: PaymentVerifier = {
    asset: async () => ({ chain: { network: "bsc", chainId: 56 }, token: { symbol: "USDT", address: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 } }) as never,
    openSession: async id => ({ payAddress: `pay-address-for-${id}` }),
    payments: async id => ({
      total: paid.get(id) ?? 0n,
      payments: paid.has(id) ? [{ amount: paid.get(id)!, transactionHash: "tx0", timestamp: 0 }] : [],
    }),
    deriveSecret: () => new TextEncoder().encode("test-secret"),
  };
  const calls: string[] = [];
  const gateway = createGateway(
    gatewayFromEnv({ GATEWAY_APIS: "prices=https://api.prices.example/api/v3", GATEWAY_PRICES_CALLS: "2" }),
    { fetch: (async (input: string | URL | Request) => (calls.push(String(input)), outside())) as typeof fetch }
  );
  const store = new MemorySessionStore();
  const paywall = createPaywall({
    seller: "test",
    verifier,
    store,
    packs: [{ id: "five", calls: 5, price: "0.25" }],
    checkIntervalMs: 0,
    cost: gateway.cost,
  });
  // The same order as in server.ts.
  const app = new Hono();
  app.get(gateway.prefix, c => c.json(gateway.catalog()));
  app.use(`${gateway.prefix}/*`, async (c, next) => {
    if (c.req.method !== "GET") return c.json({ error: "get_only" }, 405);
    if (!gateway.has(c.req.path)) return c.json({ error: "unknown_api" }, 404);
    await next();
  });
  app.use("/v1/*", paywall.hono());
  app.get(`${gateway.prefix}/*`, c => gateway.handle(c.req.raw));
  app.get("/v1/price/:symbol", c => c.json({ sample: true }));

  const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
  return { get, calls, store, pay: (id: string) => paid.set(id, 25n * 10n ** 16n) };
};

test("the catalog is free; an unknown API is turned away without an offer; a listed one asks for payment", async () => {
  const t = setup(() => Response.json({}));
  assert.equal((await t.get("/v1/gw")).status, 200);
  assert.equal((await t.get("/v1/gw/nothing/x")).status, 404);
  assert.equal((await t.store.list()).length, 0, "no offer was opened for an API that is not sold");
  const unpaid = await t.get("/v1/gw/prices/ticker/price?symbol=BNBUSDT");
  assert.equal(unpaid.status, 402);
  assert.equal(t.calls.length, 0, "the outside API is not called before payment");
});

test("a paid pack buys outside calls at their cost and the seller's own calls at 1", async () => {
  const t = setup(() => Response.json({ price: "612.4" }));
  const offer = ((await (await t.get("/v1/gw/prices/ticker/price?symbol=BNBUSDT")).json()) as any).offer;
  t.pay(offer.sessionId);

  const first = await t.get("/v1/gw/prices/ticker/price?symbol=BNBUSDT", { "x-crackpay-session": offer.sessionId });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { price: "612.4" });
  assert.equal(first.headers.get("x-crackpay-calls-remaining"), "3");
  const token = first.headers.get("x-crackpay-token")!;
  assert.equal(t.calls[0], "https://api.prices.example/api/v3/ticker/price?symbol=BNBUSDT");

  const own = await t.get("/v1/price/BNB", { authorization: `CrackPay ${token}` });
  assert.equal(own.headers.get("x-crackpay-calls-remaining"), "2");
  const second = await t.get("/v1/gw/prices/ticker/24hr", { authorization: `CrackPay ${token}` });
  assert.equal(second.headers.get("x-crackpay-calls-remaining"), "0");
  assert.equal((await t.get("/v1/gw/prices/ticker/24hr", { authorization: `CrackPay ${token}` })).status, 402);
});

test("an outside call that fails on the operator's side is not charged", async () => {
  const t = setup(() => new Response("rate limited", { status: 429 }));
  const offer = ((await (await t.get("/v1/gw/prices/x")).json()) as any).offer;
  t.pay(offer.sessionId);
  const failed = await t.get("/v1/gw/prices/x", { "x-crackpay-session": offer.sessionId });
  assert.equal(failed.status, 502);
  assert.equal(((await failed.json()) as any).error, "upstream_refused");
  assert.equal((await t.store.get(offer.sessionId))?.callsRemaining, 5, "the two calls were given back");
});
