import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createListings } from "../src/listings.ts";

const PAYOUT = "OwnerPayAddress1234567890";
const good = {
  name: "weather",
  baseUrl: "https://api.weather.example/v1",
  header: "X-API-Key: owner-secret-key",
  payoutAddress: PAYOUT,
  packs: [{ calls: 100, price: "1" }, { calls: 10, price: 0.25 }],
  about: "Forecasts",
};

const setup = (overrides: Record<string, unknown> = {}) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), "listings-")), "listings.sqlite");
  const clock = { now: 1_800_000_000_000 };
  const site = { status: 404, text: "" };
  const fetched: string[] = [];
  const listings = createListings({
    dbPath,
    secret: new TextEncoder().encode("test-secret"),
    fee: "0.1",
    isValidPayAddress: address => address.startsWith("OwnerPayAddress"),
    proofFetch: (async (input: string | URL | Request) => {
      fetched.push(String(input));
      return new Response(site.text, { status: site.status });
    }) as typeof fetch,
    now: () => clock.now,
    ...overrides,
  });
  return { listings, clock, site, fetched, dbPath };
};

test("an owner lists an API, proves the domain, and it goes on sale at their price plus the fee", async () => {
  const t = setup();
  const made = t.listings.register(good);
  assert.equal(made.status, 201);
  const token = made.body.manageToken as string;
  const proof = made.body.proof as { url: string; content: string };
  assert.equal(proof.url, "https://api.weather.example/.well-known/crackpay.txt");
  assert.match(proof.content, /^crackpay-verify=[0-9a-f]{32}$/);
  assert.equal(made.body.status, "pending");
  assert.deepEqual(t.listings.catalog(), [], "not on sale until the domain is proven");

  const early = await t.listings.verify("weather", token);
  assert.equal(early.status, 409);
  assert.equal(early.body.error, "proof_not_found");
  assert.equal((await t.listings.verify("weather", token)).status, 429, "tries are spaced out");

  t.clock.now += 6_000;
  t.site.status = 200;
  t.site.text = `# my site\n${proof.content}\n`;
  const proven = await t.listings.verify("weather", token);
  assert.equal(proven.status, 200);
  assert.equal(proven.body.status, "live");
  assert.equal(proven.body.proof, undefined);
  assert.deepEqual(t.fetched, [proof.url, proof.url]);

  assert.deepEqual(t.listings.catalog(), [{
    name: "weather",
    about: "Forecasts",
    path: "/v1/apis/weather/",
    callsPerRequest: 1,
    upstream: "https://api.weather.example/v1",
    listedBy: "owner",
    packs: [{ calls: 10, price: "0.35" }, { calls: 100, price: "1.1" }],
  }]);
  const found = t.listings.match("/v1/apis/weather/forecast/today");
  assert.equal(found?.path, "forecast/today");
  assert.deepEqual(found?.listing.header, ["X-API-Key", "owner-secret-key"]);
  assert.equal(t.listings.match("/v1/apis/nothing/x"), undefined);
  assert.equal(t.listings.match("/v1/apis/weather"), undefined);
});

test("the owner's part of a pack is its price without the fee", () => {
  const { listings } = setup();
  assert.equal(listings.ownerAmount(350_000_000_000_000_000n, 18), 250_000_000_000_000_000n);
  assert.equal(listings.ownerAmount(100_000_000_000_000_000n, 18), undefined, "nothing but the fee was paid");
});

test("the key is encrypted at rest, only a hash of the token is kept, and neither is shown again", async () => {
  const t = setup();
  const made = t.listings.register(good);
  const token = made.body.manageToken as string;
  const row = new DatabaseSync(t.dbPath).prepare("SELECT * FROM listings").get() as Record<string, string>;
  const stored = JSON.stringify(row);
  assert.ok(!stored.includes("owner-secret-key"));
  assert.ok(!stored.includes(token));

  const view = t.listings.view("weather", token);
  assert.equal(view.status, 200);
  assert.equal(view.body.hasHeader, true);
  assert.ok(!JSON.stringify(view.body).includes("owner-secret-key"));
  assert.ok(!JSON.stringify(view.body).includes(token));
  assert.ok(!JSON.stringify(t.listings.catalog()).includes("owner-secret-key"));
});

test("only the manage token opens a listing", async () => {
  const t = setup();
  const token = t.listings.register(good).body.manageToken as string;
  for (const bad of [undefined, "", "cpl_wrong", token.slice(0, -1)]) {
    assert.equal(t.listings.view("weather", bad).status, 401);
    assert.equal((await t.listings.verify("weather", bad)).status, 401);
    assert.equal(t.listings.update("weather", bad, { about: "x" }).status, 401);
    assert.equal(t.listings.remove("weather", bad, false).status, 401);
  }
  assert.equal(t.listings.view("nothing", token).status, 401);
  assert.equal(t.listings.view("weather", token).status, 200);
});

test("what cannot be a listing is refused", () => {
  const { listings } = setup();
  for (const [change, why] of [
    [{ name: "A" }, "name"],
    [{ name: "has space" }, "name"],
    [{ baseUrl: "http://api.weather.example" }, "http"],
    [{ baseUrl: "https://key:secret@api.weather.example" }, "credentials"],
    [{ baseUrl: "https://api.weather.example/v1?key=1" }, "query"],
    [{ baseUrl: "https://api.weather.example:8443" }, "port"],
    [{ baseUrl: "https://10.89.0.3/v1" }, "private address"],
    [{ baseUrl: "https://[::1]/v1" }, "loopback"],
    [{ baseUrl: "https://crackpay-api/v1" }, "inside name"],
    [{ baseUrl: "https://db.internal/v1" }, "inside name"],
    [{ header: "no colon" }, "header"],
    [{ header: "Host: evil.example" }, "host header"],
    [{ header: "X-Key: line\r\nInjected: 1" }, "header injection"],
    [{ payoutAddress: "0x55d398326f99059ff775485246999027b3197955" }, "not a Pay Address"],
    [{ packs: [] }, "no packs"],
    [{ packs: [{ calls: 10, price: "0" }] }, "free"],
    [{ packs: [{ calls: 10, price: "-1" }] }, "negative"],
    [{ packs: [{ calls: 0, price: "1" }] }, "no calls"],
    [{ packs: [{ calls: 10, price: "1" }, { calls: 10, price: "2" }] }, "same pack twice"],
    [{ packs: [{ calls: 1, price: "1" }, { calls: 2, price: "1" }, { calls: 3, price: "1" }, { calls: 4, price: "1" }] }, "too many packs"],
    [{ about: "x".repeat(201) }, "long description"],
  ] as const) {
    const result = listings.register({ ...good, ...change });
    assert.equal(result.status, 400, why);
    assert.equal(result.body.error, "invalid_listing", why);
  }
  assert.equal(listings.register(null).status, 400);
  assert.equal(listings.register(good).status, 201);
  assert.equal(listings.register(good).status, 409, "a name is given out once");
});

test("unproven listings are few, and lapse", () => {
  const t = setup({ maxPerHour: 2 });
  assert.equal(t.listings.register({ ...good, name: "one" }).status, 201);
  assert.equal(t.listings.register({ ...good, name: "two" }).status, 201);
  assert.equal(t.listings.register({ ...good, name: "three" }).status, 503);
  t.clock.now += 49 * 60 * 60_000;
  assert.equal(t.listings.register({ ...good, name: "one" }).status, 201, "the old claim on the name lapsed with its proof");
});

test("the owner changes prices, pauses, and removes; the address stays what was proven", async () => {
  const t = setup();
  const token = t.listings.register(good).body.manageToken as string;
  assert.equal(t.listings.update("weather", token, { paused: true }).status, 400, "nothing to pause before it is proven");
  t.site.status = 200;
  t.site.text = (t.listings.view("weather", token).body.proof as { content: string }).content;
  await t.listings.verify("weather", token);

  assert.equal(t.listings.update("weather", token, { baseUrl: "https://elsewhere.example" }).status, 400);
  const repriced = t.listings.update("weather", token, { packs: [{ calls: 50, price: "2" }], header: "", payoutAddress: "OwnerPayAddressTheSecond00" });
  assert.equal(repriced.status, 200);
  assert.equal(repriced.body.hasHeader, false);
  assert.equal(repriced.body.payoutAddress, "OwnerPayAddressTheSecond00");
  assert.deepEqual(t.listings.catalog()[0]!.packs, [{ calls: 50, price: "2.1" }]);

  assert.equal(t.listings.update("weather", token, { paused: true }).body.status, "paused");
  assert.deepEqual(t.listings.catalog(), []);
  assert.equal(t.listings.match("/v1/apis/weather/x")?.listing.status, "paused", "still there for packs already bought");
  assert.equal(t.listings.update("weather", token, { paused: false }).body.status, "live");

  assert.equal(t.listings.remove("weather", token, true).status, 200);
  assert.equal(t.listings.match("/v1/apis/weather/x")?.listing.status, "removed", "sold packs are still served and paid out");
  assert.equal(t.listings.register(good).status, 409, "and the name is not handed to someone else");
  assert.equal(t.listings.update("weather", token, { paused: false }).status, 410);

  const other = t.listings.register({ ...good, name: "unsold" }).body.manageToken as string;
  assert.equal(t.listings.remove("unsold", other, false).status, 200);
  assert.equal(t.listings.get("unsold"), undefined, "nothing was sold, so nothing is kept");
});
