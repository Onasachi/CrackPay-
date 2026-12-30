/**
 * Demo seller: a market-data API behind the CrackPay paywall.
 * The quotes are generated sample data, not real prices.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { keyDir, loadOrCreateSeed } from "@crackpay/core";
import { publicFetch } from "@crackpay/core/public-fetch";
import { createPaywall, createSweeper, SqliteSessionStore, type Paywall, type Session } from "@crackpay/server";
import { createVerifier, isValidPayAddress } from "@crackpay/verifier";
import { Hono, type Context } from "hono";
import { formatUnits } from "viem";
import { createGateway, forward, gatewayFromEnv } from "./gateway.ts";
import { createListings, type Listing } from "./listings.ts";

const dataDir = dirname(keyDir());
mkdirSync(dataDir, { recursive: true });

// The whole integration: a verifier, a paywall, one `use`.
const verifier = createVerifier({
  masterSeed: loadOrCreateSeed("seller").seed,
  // Set to keep swept revenue in a wallet whose seed is not on this server.
  treasuryPayAddress: process.env.TREASURY_PAY_ADDRESS || undefined,
  registration: {
    onError: (error, sessionId) =>
      console.warn(`session ${sessionId.slice(0, 8)}: its key is not registered yet (${error instanceof Error ? error.message : error}); it will be when the session is claimed`),
  },
});
const store = new SqliteSessionStore(join(dataDir, "demo-api.sqlite"));
// Outside APIs resold through this paywall, if GATEWAY_APIS lists any.
const gateway = createGateway(gatewayFromEnv());
// APIs their own owners list here. Buyers pay the owner's price plus LISTING_FEE; the owner's
// part is forwarded to the owner's wallet. LISTINGS=0 turns the whole thing off.
const listings =
  process.env.LISTINGS === "0"
    ? undefined
    : createListings({
        dbPath: join(dataDir, "listings.sqlite"),
        secret: verifier.deriveSecret("listing-keys"),
        fee: process.env.LISTING_FEE ?? "0.1",
        isValidPayAddress,
        proofFetch: publicFetch,
      });
const ofListing = (session: Pick<Session, "resource">) =>
  listings !== undefined && session.resource.startsWith(`${listings.prefix}/`);
const paywall = createPaywall({
  seller: "crackpay-demo-api",
  verifier,
  store,
  packs: [
    // Priced well above the flat ~0.014 network fee the seller pays to sweep a pack.
    { id: "starter", calls: 25, price: "0.25" },
    { id: "bulk", calls: 150, price: "1.00" },
  ],
  // An outside API can use more than one of a pack's calls per request.
  cost: gateway.cost,
  // A pack bought for an owner's listing is that listing's alone.
  owns: session => !ofListing(session),
  onError: error => console.error("payment backend:", error),
});

/** Everything sold here that is not this seller's own: the operator's gateway and owners' listings. */
const catalog = () => {
  const own = gateway.catalog();
  return {
    apis: [...own.apis, ...(listings?.catalog() ?? [])],
    note: own.note,
    ...(listings ? { listing: { fee: listings.fee, how: "POST /v1/listings, or the form at /list.html" } } : {}),
  };
};

const app = new Hono();

app.get("/healthz", c => c.text("ok"));
app.get("/", c =>
  c.json({
    name: "CrackPay demo API",
    paid: ["GET /v1/price/:symbol", ...catalog().apis.map(api => `GET ${api.path}…`)],
    catalog: `GET ${gateway.prefix}`,
    note: "Sample data. Unpaid requests get HTTP 402 with a shielded payment offer.",
  })
);

// The seller's private revenue view. The token is the only thing guarding it.
const adminToken = process.env.SELLER_ADMIN_TOKEN ?? randomBytes(18).toString("base64url");
const sellerPage = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../public/seller.html"),
  "utf8"
);
app.get("/seller", c => c.html(sellerPage));
app.get("/seller/api/revenue", async c => {
  const given = Buffer.from(c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "");
  const expected = Buffer.from(adminToken);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const [{ token, chain }, sessions, treasury] = await Promise.all([
    verifier.asset(),
    store.list(),
    verifier.treasury().catch(() => undefined),
  ]);
  const show = (amount: bigint) => formatUnits(amount, token.decimals);
  // Packs sold for owners' listings are the owners' revenue, not this seller's: counted apart.
  const paid = sessions.filter(s => s.status === "paid" && !ofListing(s));
  const forOwners = sessions.filter(s => s.status === "paid" && ofListing(s));
  const revenue = paid.reduce((sum, s) => sum + BigInt(s.paidAmount ?? "0"), 0n);
  const since = Date.now() - 24 * 60 * 60_000;
  return c.json({
    token: token.symbol,
    network: chain.network,
    explorerUrl: chain.explorerUrl ?? "https://bscscan.com",
    totals: {
      packsSold: paid.length,
      revenue: show(revenue),
      revenue24h: show(
        paid
          .filter(s => (s.paidAt ?? 0) >= since)
          .reduce((sum, s) => sum + BigInt(s.paidAmount ?? "0"), 0n)
      ),
      callsSold: paid.reduce((sum, s) => sum + s.callsTotal, 0),
      callsServed: paid.reduce((sum, s) => sum + s.callsTotal - s.callsRemaining, 0),
      openOffers: await store.countOpen(Date.now()),
      unpaidOffers: sessions.length - paid.length - forOwners.length,
    },
    listings: listings && {
      fee: listings.fee,
      packsSold: forOwners.length,
      taken: show(forOwners.reduce((sum, s) => sum + BigInt(s.paidAmount ?? "0"), 0n)),
      awaitingPayout: forOwners.filter(s => !s.sweptAt).length,
    },
    treasury: treasury && {
      custody: treasury.custody,
      balance: treasury.balance === null ? null : show(treasury.balance),
      payAddress: `${treasury.payAddress.slice(0, 12)}…${treasury.payAddress.slice(-6)}`,
    },
    sessions: paid.slice(0, 50).map(s => ({
      id: s.id.slice(0, 8),
      paidAt: s.paidAt && new Date(s.paidAt).toISOString(),
      pack: s.packId,
      paid: show(BigInt(s.paidAmount ?? "0")),
      swept: Boolean(s.sweptAt),
      callsUsed: s.callsTotal - s.callsRemaining,
      callsTotal: s.callsTotal,
      transactionHashes: s.transactionHashes.map(h => `0x${h.replace(/^0x/i, "").toLowerCase()}`),
    })),
  });
});

// The gateway's list is free, and a name it does not sell is turned away before an offer is made.
app.get(gateway.prefix, c => c.json(catalog()));
app.use(`${gateway.prefix}/*`, async (c, next) => {
  if (c.req.method !== "GET") return c.json({ error: "get_only" }, 405);
  if (!gateway.has(c.req.path)) return c.json({ error: "unknown_api", catalog: gateway.prefix }, 404);
  await next();
});

if (listings) {
  const bearer = (c: Context) => c.req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  /** A small JSON body, or undefined. */
  const body = async (c: Context) => {
    const raw = await c.req.text();
    if (raw.length > 10_000) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  };
  const send = (c: Context, result: { status: number; body: Record<string, unknown> }) =>
    c.json(result.body, result.status as 200, { "Cache-Control": "no-store" });
  const sessionsOf = async (name: string) =>
    (await store.list()).filter(s => s.status === "paid" && s.resource.startsWith(`${listings.prefix}/${name}/`));
  /** What the owner has earned: their part of each pack sold, and how much of it has been sent. */
  const earnings = async (name: string) => {
    const { token } = await verifier.asset();
    const sold = await sessionsOf(name);
    const part = (s: Session) => {
      const pack = s.packs.find(p => p.id === s.packId);
      return (pack && listings.ownerAmount(BigInt(pack.amount), token.decimals)) ?? 0n;
    };
    const sum = (list: Session[]) => formatUnits(list.reduce((total, s) => total + part(s), 0n), token.decimals);
    return {
      token: token.symbol,
      packsSold: sold.length,
      callsServed: sold.reduce((total, s) => total + s.callsTotal - s.callsRemaining, 0),
      earned: sum(sold),
      paidOut: sum(sold.filter(s => s.sweptAt && s.sweepTransactionHash)),
      onItsWay: sum(sold.filter(s => !s.sweptAt)),
    };
  };

  app.post("/v1/listings", async c => send(c, listings.register(await body(c))));
  app.post("/v1/listings/:name/verify", async c => send(c, await listings.verify(c.req.param("name"), bearer(c))));
  app.get("/v1/listings/:name", async c => {
    const result = listings.view(c.req.param("name"), bearer(c));
    if (result.status === 200) result.body.earnings = await earnings(c.req.param("name"));
    return send(c, result);
  });
  app.patch("/v1/listings/:name", async c => send(c, listings.update(c.req.param("name"), bearer(c), await body(c))));
  app.delete("/v1/listings/:name", async c => {
    const name = c.req.param("name");
    return send(c, listings.remove(name, bearer(c), (await sessionsOf(name)).length > 0));
  });

  // One paywall per listing, since each has its own prices; made again when the prices change.
  const paywalls = new Map<string, { prices: string; paywall: Paywall }>();
  const paywallFor = (listing: Listing) => {
    const packs = listings.offerPacks(listing);
    const prices = JSON.stringify(packs);
    const kept = paywalls.get(listing.name);
    if (kept?.prices === prices) return kept.paywall;
    const made = createPaywall({
      seller: `${listing.name} (via CrackPay)`,
      verifier,
      store,
      packs,
      owns: session => session.resource.startsWith(`${listings.prefix}/${listing.name}/`),
      onError: error => console.error("payment backend:", error),
    });
    paywalls.set(listing.name, { prices, paywall: made });
    return made;
  };

  app.all(`${listings.prefix}/*`, async c => {
    const found = listings.match(c.req.path);
    if (!found || found.listing.status === "pending") return c.json({ error: "unknown_api", catalog: gateway.prefix }, 404);
    if (c.req.method !== "GET") return c.json({ error: "get_only" }, 405);
    const { listing, path } = found;
    const onSale = listing.status === "live";
    // Off sale: packs already bought are still served, and nothing new is offered.
    const presents = c.req.header("x-crackpay-session") || c.req.header("authorization");
    const notOnSale = () => c.json({ error: "not_on_sale", message: "This API is not on sale here just now." }, 404);
    if (!onSale && !presents) return notOnSale();

    const gate = await paywallFor(listing).gate(c.req.raw);
    if (!gate.ok) return onSale || gate.response.status !== 402 ? gate.response : notOnSale();
    const answer = await forward(listing, path, new URL(c.req.url).search, c.req.header("accept") ?? null, publicFetch);
    if (answer.status >= 500) {
      await gate.refund();
      return answer;
    }
    for (const [name, value] of Object.entries(gate.headers)) answer.headers.set(name, value);
    return answer;
  });
}

app.use("/v1/*", paywall.hono());

app.get(`${gateway.prefix}/*`, c => gateway.handle(c.req.raw));

app.get("/v1/price/:symbol", c => {
  const symbol = c.req.param("symbol").toUpperCase();
  // Deterministic sample quote: stable per symbol, drifting a little each minute.
  const seed = [...symbol].reduce((sum, ch) => sum * 31 + ch.charCodeAt(0), 7);
  const base = 1 + (seed % 90_000) / 100;
  const drift = Math.sin(Date.now() / 60_000 + seed) * 0.01;
  return c.json({
    symbol,
    price: Number((base * (1 + drift)).toFixed(2)),
    currency: "USD",
    sample: true,
    at: new Date().toISOString(),
  });
});

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: "internal_error" }, 500);
});

const port = Number(process.env.PORT ?? 8402);
// Sweep paid sessions to the treasury as they arrive. On by default with a cold
// treasury, where it is what keeps revenue off this server; AUTO_SWEEP=1 or 0 overrides.
const autoSweep = process.env.AUTO_SWEEP
  ? process.env.AUTO_SWEEP === "1"
  : Boolean(process.env.TREASURY_PAY_ADDRESS);
// Owners are paid by the sweep, so with listings it runs whatever AUTO_SWEEP says, for their
// sessions at least.
if (autoSweep || listings) {
  createSweeper({
    verifier,
    store,
    only: autoSweep ? undefined : ofListing,
    shareOf: async session => {
      if (!listings || !ofListing(session)) return undefined;
      const listing = listings.match(session.resource)?.listing;
      const pack = session.packs.find(p => p.id === session.packId);
      if (!listing || !pack) return undefined;
      const { token } = await verifier.asset();
      const amount = listings.ownerAmount(BigInt(pack.amount), token.decimals);
      return amount === undefined ? undefined : { payAddress: listing.payoutAddress, amount };
    },
    intervalMs: Number(process.env.SWEEP_INTERVAL_SECONDS ?? 60) * 1000,
    maxFeePercent: Number(process.env.SWEEP_MAX_FEE_PERCENT ?? 10),
    onEvent: event => {
      const id = event.sessionId.slice(0, 8);
      if (event.type === "swept") console.log(`swept session ${id} to the treasury${event.shared ? ", with its owner's part sent to the owner" : ""}: ${event.transactionHash}`);
      else if (event.type === "skipped") console.log(`session ${id} left in place: the fee is too large a share of it`);
      else console.error(`sweep of session ${id} failed, will retry:`, event.error instanceof Error ? event.error.message : event.error);
    },
  }).start();
}

serve({ fetch: app.fetch, port }, () => {
  // Fetch the network's configuration now, so the first visitor does not wait for it.
  verifier.asset().catch(error =>
    console.warn(`warm-up failed, will retry on the first request: ${error instanceof Error ? error.message : error}`)
  );
  console.log(`demo API on http://localhost:${port}  (try GET /v1/price/BNB)`);
  const sold = gateway.catalog().apis;
  console.log(`listings: ${listings ? `open, fee ${listings.fee} a pack, ${listings.catalog().length} on sale` : "off"}`);
  console.log(`gateway: ${sold.length ? sold.map(api => `${api.name} -> ${api.upstream} (${api.callsPerRequest} per request)`).join(", ") : "no outside APIs listed"}`);
  console.log(
    `treasury: ${process.env.TREASURY_PAY_ADDRESS ? "cold" : "hot (on this machine)"}, automatic sweep ${autoSweep ? "on" : "off"}`
  );
  console.log(
    `seller view on http://localhost:${port}/seller  ${process.env.SELLER_ADMIN_TOKEN ? "(token from SELLER_ADMIN_TOKEN)" : `token: ${adminToken}`}`
  );
});
