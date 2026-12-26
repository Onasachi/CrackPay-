/**
 * Demo seller: a market-data API behind the CrackPay paywall.
 * The quotes are generated sample data, not real prices.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { keyDir, loadOrCreateSeed } from "@crackpay/core";
import { createPaywall, SqliteSessionStore } from "@crackpay/server";
import { createVerifier } from "@crackpay/verifier";
import { Hono } from "hono";

const dataDir = dirname(keyDir());
mkdirSync(dataDir, { recursive: true });

// The whole integration: a verifier, a paywall, one `use`.
const verifier = createVerifier({ masterSeed: loadOrCreateSeed("seller").seed });
const paywall = createPaywall({
  seller: "crackpay-demo-api",
  verifier,
  store: new SqliteSessionStore(join(dataDir, "demo-api.sqlite")),
  packs: [
    // Priced well above the flat ~0.014 network fee the seller pays to sweep a pack.
    { id: "starter", calls: 25, price: "0.25" },
    { id: "bulk", calls: 150, price: "1.00" },
  ],
  onError: error => console.error("payment backend:", error),
});

const app = new Hono();

app.get("/", c =>
  c.json({
    name: "CrackPay demo API",
    paid: ["GET /v1/price/:symbol"],
    note: "Sample data. Unpaid requests get HTTP 402 with a shielded payment offer.",
  })
);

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
serve({ fetch: app.fetch, port }, () =>
  console.log(`demo API on http://localhost:${port}  (try GET /v1/price/BNB)`)
);
