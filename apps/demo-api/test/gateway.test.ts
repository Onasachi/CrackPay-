import assert from "node:assert/strict";
import { test } from "node:test";
import { createGateway, gatewayFromEnv } from "../src/gateway.ts";

const env = {
  GATEWAY_APIS: "prices=https://api.prices.example/api/v3, open-meteo=https://api.open-meteo.example/v1/",
  GATEWAY_PRICES_HEADER: "X-API-Key: operator-secret",
  GATEWAY_PRICES_CALLS: "2",
  GATEWAY_PRICES_ABOUT: "Spot prices",
};

const upstream = (handler: (url: URL, headers: Headers) => Response) => {
  const seen: { url: string; headers: Headers; redirect?: string }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: String(input), headers, redirect: init?.redirect });
    return handler(new URL(String(input)), headers);
  }) as typeof globalThis.fetch;
  return { fetch, seen };
};
const get = (path: string, headers: Record<string, string> = {}) => new Request(`https://seller.example${path}`, { headers });

test("settings list the APIs, each with its key, cost and description", () => {
  const [prices, meteo] = gatewayFromEnv(env);
  assert.deepEqual(prices!.header, ["X-API-Key", "operator-secret"]);
  assert.equal(prices!.calls, 2);
  assert.equal(meteo!.calls, 1);
  assert.equal(meteo!.header, undefined);
  assert.deepEqual(gatewayFromEnv({}), []);
  for (const bad of [
    { GATEWAY_APIS: "Prices=https://a.example" },
    { GATEWAY_APIS: "prices=http://a.example" },
    { GATEWAY_APIS: "prices=https://key@a.example" },
    { GATEWAY_APIS: "prices=https://a.example?key=1" },
    { GATEWAY_APIS: "prices=https://a.example", GATEWAY_PRICES_CALLS: "0" },
    { GATEWAY_APIS: "prices=https://a.example", GATEWAY_PRICES_HEADER: "no-colon" },
  ]) {
    assert.throws(() => gatewayFromEnv(bad), JSON.stringify(bad));
  }
});

test("the catalog shows what is sold and never the key", () => {
  const gateway = createGateway(gatewayFromEnv(env));
  const catalog = gateway.catalog();
  assert.deepEqual(catalog.apis[0], {
    name: "prices",
    about: "Spot prices",
    path: "/v1/gw/prices/",
    callsPerRequest: 2,
    upstream: "https://api.prices.example/api/v3",
  });
  assert.ok(!JSON.stringify(catalog).includes("operator-secret"));
});

test("a call goes to the listed API with the operator's key and the buyer's query, and nothing else of the buyer's", async () => {
  const { fetch, seen } = upstream(() => Response.json({ price: "612.4" }, { headers: { "set-cookie": "a=b", "x-ratelimit-remaining": "9" } }));
  const gateway = createGateway(gatewayFromEnv(env), { fetch });
  const response = await gateway.handle(
    get("/v1/gw/prices/ticker/price?symbol=BNBUSDT", { authorization: "CrackPay tok", "x-crackpay-session": "s", cookie: "c=1" })
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { price: "612.4" });
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("x-ratelimit-remaining"), null);

  assert.equal(seen[0]!.url, "https://api.prices.example/api/v3/ticker/price?symbol=BNBUSDT");
  assert.equal(seen[0]!.headers.get("x-api-key"), "operator-secret");
  assert.equal(seen[0]!.redirect, "manual");
  for (const name of ["authorization", "x-crackpay-session", "cookie"]) assert.equal(seen[0]!.headers.get(name), null, name);
});

test("the cost of a request is its API's, and 1 anywhere else", () => {
  const gateway = createGateway(gatewayFromEnv(env));
  assert.equal(gateway.cost(get("/v1/gw/prices/ticker")), 2);
  assert.equal(gateway.cost(get("/v1/gw/open-meteo/forecast")), 1);
  assert.equal(gateway.cost(get("/v1/price/BNB")), 1);
  assert.equal(gateway.has("/v1/gw/prices/x"), true);
  assert.equal(gateway.has("/v1/gw/nothing/x"), false);
});

test("a path cannot climb out of the listed API", async () => {
  const { fetch, seen } = upstream(() => Response.json({}));
  const gateway = createGateway(gatewayFromEnv(env), { fetch });
  for (const path of [
    "/v1/gw/prices/../../admin",
    "/v1/gw/prices/..%2f..%2fadmin",
    "/v1/gw/prices/%2e%2e/%2e%2e/admin",
    "/v1/gw/prices/..\\..\\admin",
    "/v1/gw/prices//evil.example/x",
  ]) {
    const response = await gateway.handle(get(path));
    for (const call of seen) {
      const url = new URL(call.url);
      assert.equal(url.origin, "https://api.prices.example", path);
      assert.ok(url.pathname.startsWith("/api/v3/"), `${path} -> ${call.url}`);
    }
    // Refused here, or already resolved by the URL parser to a path that is not the gateway's.
    if (!seen.length) assert.ok([400, 404].includes(response.status), path);
    seen.length = 0;
  }
  assert.equal((await gateway.handle(get("/v1/gw/nothing/x"))).status, 404);
  assert.equal((await gateway.handle(new Request("https://seller.example/v1/gw/prices/x", { method: "POST" }))).status, 405);
});

test("the operator's troubles come back as 502, so the call is given back, and say nothing of the account", async () => {
  for (const status of [401, 403, 429, 500, 503, 302]) {
    const { fetch } = upstream(() => new Response("key operator-secret is over its limit", { status, headers: { location: "https://elsewhere.example" } }));
    const response = await createGateway(gatewayFromEnv(env), { fetch }).handle(get("/v1/gw/prices/x"));
    assert.equal(response.status, 502, String(status));
    const body = await response.text();
    assert.ok(!body.includes("operator-secret"), String(status));
    assert.equal(JSON.parse(body).error, "upstream_refused");
  }
  const down = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof globalThis.fetch;
  const response = await createGateway(gatewayFromEnv(env), { fetch: down }).handle(get("/v1/gw/prices/x"));
  assert.equal(response.status, 502);
  assert.equal((await response.json() as { error: string }).error, "upstream_unreachable");
});

test("the buyer's own mistake is passed on as the outside API gave it", async () => {
  const { fetch } = upstream(() => Response.json({ msg: "Invalid symbol." }, { status: 400 }));
  const response = await createGateway(gatewayFromEnv(env), { fetch }).handle(get("/v1/gw/prices/ticker/price?symbol=NOPE"));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { msg: "Invalid symbol." });
});

test("an answer past the size limit is not passed on", async () => {
  const { fetch } = upstream(() => new Response("x".repeat(1_000_001)));
  const response = await createGateway(gatewayFromEnv(env), { fetch }).handle(get("/v1/gw/prices/big"));
  assert.equal(response.status, 502);
});
