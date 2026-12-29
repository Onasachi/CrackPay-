---
id: sell
title: Sell an API
---

The paywall is middleware. It answers unpaid requests with HTTP 402, watches for the payment, and counts calls.

```ts
import { createPaywall, SqliteSessionStore } from "@crackpay/server";
import { createVerifier } from "@crackpay/verifier";

const verifier = createVerifier({ masterSeed });   // 32 secret bytes
const paywall = createPaywall({
  seller: "my-api",
  verifier,
  store: new SqliteSessionStore("sessions.sqlite"),
  packs: [{ id: "starter", calls: 25, price: "0.25" }],
});

app.use("/v1/*", paywall.hono());     // or paywall.express()
```

## How it behaves

- **One seed is the whole seller identity.** Every purchase gets its own receiving keys, derived from the seed and the session ID. Back up the seed and you can always recover every payment.
- **Sessions are never deleted,** only marked expired, because the session ID is needed to find a payment that arrives late.
- **A failed call is not charged.** If your handler returns a 5xx, the call goes back on the pack.
- **If the payment network is unreachable,** the paywall answers 503 rather than guessing.

:::note
The Hono adapter is the one exercised end to end. The Express adapter is written but has not been run against a live payment yet.
:::

## Pricing packs

The network fee is flat, about 0.014 USDT per transfer whatever the amount. The buyer pays it once per pack, and the seller pays it again to sweep that pack. Price packs in quarters and dollars, not cents: see the table in [Collect revenue](./revenue.md#what-a-sweep-costs).

## The seller's revenue page

The demo API serves a private page at `/seller` showing revenue, packs sold, calls served and the treasury. It asks for an access token: set `SELLER_ADMIN_TOKEN` to choose it, or read the random one the API prints when it starts.

## Deploying

The repository's `deploy/` folder has a Dockerfile setup and a Compose file for running the API and the website behind a reverse proxy, with the seller's seed in a named volume. See `deploy/README.md`.
