---
id: limits
title: Limits, and what is sample
---

## What is real and what is sample

| Part | Status |
| --- | --- |
| Payments, sweeps, fees | Real USDT on BNB Smart Chain mainnet. AnomaPay has no testnet |
| The 402 offers, sessions, call metering, spending caps | Real, running on the live server |
| Prices returned by the demo API (`/v1/price/<symbol>`) | **Sample data.** Deterministic placeholders, marked `"sample": true` in every response |
| The chain in `pnpm test` | **A fake.** Unit tests do not touch the network |
| Proving and indexing | Hosted by Anoma, not by CrackPay |

## Limits

- **Funding is public.** The operator's deposit into the shielded pool is an ordinary transaction. Topping up in round amounts, ahead of need, keeps it unlinkable to any purchase.
- **The seller sees an IP address.** Network-level privacy is out of scope.
- **Proving is hosted.** Transfers are signed on your machine but proven and relayed by Anoma's backend. It sees the details of a transfer, and CrackPay inherits its uptime.
- **The network fee is flat,** about 0.014 USDT per transfer. Packs are priced in quarters and dollars, not cents.
- **It runs on mainnet.** Every payment is real USDT.
- **A listed API's owner is paid through the gateway.** For [an API its owner lists](./listing.md), the gateway holds each payment for about a minute before forwarding the owner's part. Everywhere else in CrackPay a receiver's money is their own from the start.
- **There is no buyer app.** A buyer is an agent with the MCP server, or code using the client.

## Not yet run

- `payout()` from a hot treasury to an ordinary wallet.
- A sale of an API listed by its owner, and the transfer that forwards the owner's part: one transfer with two receivers, which is built by the same code as the sweep but has not been sent on mainnet.
- A paid call through the gateway to an outside API.
- The connector open to a second seller: only one CrackPay seller exists so far.
- A withdrawal from the cold treasury to a `0x` address.
- The Express adapter against a live payment.
- The MCP server inside a desktop chat app; it has been driven through the MCP protocol by the repository's own script.
