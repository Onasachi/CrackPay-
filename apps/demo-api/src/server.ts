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
import { createPaywall, createSweeper, SqliteSessionStore } from "@crackpay/server";
import { createVerifier } from "@crackpay/verifier";
import { Hono } from "hono";
import { formatUnits } from "viem";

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
const paywall = createPaywall({
  seller: "crackpay-demo-api",
  verifier,
  store,
  packs: [
    // Priced well above the flat ~0.014 network fee the seller pays to sweep a pack.
    { id: "starter", calls: 25, price: "0.25" },
    { id: "bulk", calls: 150, price: "1.00" },
  ],
  onError: error => console.error("payment backend:", error),
});

const app = new Hono();

app.get("/healthz", c => c.text("ok"));
app.get("/", c =>
  c.json({
    name: "CrackPay demo API",
    paid: ["GET /v1/price/:symbol"],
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
  const paid = sessions.filter(s => s.status === "paid");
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
      unpaidOffers: sessions.length - paid.length,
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

app.use("/v1/*", paywall.hono());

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
if (autoSweep) {
  createSweeper({
    verifier,
    store,
    intervalMs: Number(process.env.SWEEP_INTERVAL_SECONDS ?? 60) * 1000,
    maxFeePercent: Number(process.env.SWEEP_MAX_FEE_PERCENT ?? 10),
    onEvent: event => {
      const id = event.sessionId.slice(0, 8);
      if (event.type === "swept") console.log(`swept session ${id} to the treasury: ${event.transactionHash}`);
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
  console.log(
    `treasury: ${process.env.TREASURY_PAY_ADDRESS ? "cold" : "hot (on this machine)"}, automatic sweep ${autoSweep ? "on" : "off"}`
  );
  console.log(
    `seller view on http://localhost:${port}/seller  ${process.env.SELLER_ADMIN_TOKEN ? "(token from SELLER_ADMIN_TOKEN)" : `token: ${adminToken}`}`
  );
});
