---
id: revenue
title: Collect revenue
---

Each pack is paid into its own keyring. A **sweep** moves it to the seller's treasury; a **payout** withdraws from the treasury to an ordinary wallet.

```bash
pnpm demo:sweep            # price every sweep, send nothing
pnpm demo:sweep --send     # sweep sessions where the fee is under 10%
```

```ts
await verifier.sweep(sessionId, { send: true });
await verifier.payout({ to: "0x…", amount, send: true });
```

## What a sweep costs

The network fee is flat, about 0.014 USDT per transfer, and the seller pays it once per sweep. That sets a floor on pack prices:

| Pack price | Sweep cost |
| --- | ---: |
| 0.05 USDT | 27% |
| 0.25 USDT | 5.3% |
| 1.00 USDT | 1.3% |

Small sessions can be left where they are; their funds stay recoverable from the seed.

## Cold treasury

The API server's seed can spend whatever it holds, so by default a break-in there costs the seller everything that has been swept. A cold treasury removes that: sweeps go to a wallet whose seed is kept somewhere else.

```bash
# on a machine that is not the API server
pnpm spike:wallet treasury          # makes the wallet, prints its Pay Address

# on the API server
TREASURY_PAY_ADDRESS=<that Pay Address> pnpm demo:sweep --send

# back on the first machine: check the balance, withdraw to an ordinary wallet
pnpm spike:wallet treasury
pnpm spike:transfer --from treasury --to 0x… --amount 1 --send
```

```ts
const verifier = createVerifier({ masterSeed, treasuryPayAddress });
```

- **The server can no longer spend swept revenue,** or even see the treasury's balance. `payout()` refuses.
- **A break-in exposes only what has not been swept yet.** Sweep often to keep that small.
- **A mistyped address stops the server from starting,** rather than sending revenue where nobody can spend it.

## Automatic sweep

With a cold treasury the demo API sweeps by itself: every minute it moves each newly paid session to the treasury, so the server's seed guards about a minute of revenue rather than all of it.

```ts
createSweeper({ verifier, store, intervalMs: 60_000, maxFeePercent: 10 }).start();
```

- **Small payments stay put.** A payment is left on the server when the fee would take more than `maxFeePercent` of it.
- **Failures retry.** A sweep that fails is tried again on the next pass, and cannot be paid twice.
- **Demo API settings:** `AUTO_SWEEP`, `SWEEP_INTERVAL_SECONDS`, `SWEEP_MAX_FEE_PERCENT`.

## What has been run

| Path | Status |
| --- | --- |
| Manual sweep to a hot treasury | Run with real funds |
| Automatic sweep to a cold treasury | Run with real funds on the live server: see [Measured numbers](./numbers.md#the-live-run) |
| Withdrawal from a treasury to an ordinary `0x` wallet | Priced against the live network, not yet sent |
| `payout()` from a hot treasury | Written, not yet run |
