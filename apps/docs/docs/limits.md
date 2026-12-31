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
- A paid call to an API the operator resells with `GATEWAY_APIS`. (A paid call to an API listed by its owner has run: see below.)
- The connector open to a second seller: only one CrackPay seller exists so far.
- A withdrawal from the cold treasury to a `0x` address.
- The Express adapter against a live payment.
- The MCP server inside a desktop chat app; it has been driven through the MCP protocol by the repository's own script.

## Run once: a sale through an owner's listing

On 31 December 2026 the whole path for [an API listed by its owner](./listing.md) ran on the public gateway, on BNB Smart Chain mainnet, with real funds:

1. `https://remesso.xyz/api` was listed as `remesso`, one pack of 5 calls at 0.05 USDT, so 0.15 to the buyer with the 0.1 fee.
2. The domain check passed against `https://remesso.xyz/.well-known/crackpay.txt`.
3. A buyer found it through the connector in a chat app, paid 0.15 USDT from a passkey wallet, and the call returned the API's answer.
4. Within about two minutes the gateway forwarded the payment in one transfer with two receivers:

| Receiver | Amount (USDT) |
|---|---|
| The owner's wallet | 0.05 |
| The gateway's treasury | 0.085502 |
| Network fee | 0.014498 |
| **Paid by the buyer** | **0.15** |

The owner got their price whole; the network fee came out of the gateway's part. That is one run, not a measure of reliability.
