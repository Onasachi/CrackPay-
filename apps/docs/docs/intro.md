---
id: intro
slug: /
title: Build with CrackPay
sidebar_label: Start here
---

CrackPay is a shielded pay-per-call rail for AI agents. An API answers an unpaid request with HTTP 402; an agent buys a pack of calls with one shielded payment through AnomaPay on BNB Smart Chain, then spends the pack instantly.

It has two halves: a **paywall** for API sellers and a **paying client** for agents. Both talk to AnomaPay's hosted services on BNB Smart Chain mainnet. Neither needs an API key, an account or a contract deployment, and no CrackPay service sits between buyer and seller.

## See it in ten seconds

A paywalled sample API is live. Ask it for a price without paying:

```bash
curl -i https://crackpay.xyz/v1/price/BNB
```

It answers `402 Payment Required` with an offer: the packs on sale, the token, and a shielded address made for that one request. To pay it from your own agent, see [Pay from an agent](./agent.md).

## Run it locally

You need Node 22.13 or newer and pnpm.

```bash
git clone https://github.com/Onasachi/CrackPay-.git
cd CrackPay-
pnpm install
pnpm spike:health     # checks the AnomaPay backend and indexer
pnpm demo:api         # a paywalled sample API on :8402
pnpm web              # the website on :8400
```

To make a payment, an agent wallet needs shielded USDT. Run `pnpm spike:wallet agent` to create one and print its Pay Address, then send USDT to that address from [anomapay.app](https://anomapay.app).

:::caution Real funds
There is no testnet for AnomaPay on BNB Smart Chain. Every payment is real USDT, so start with a dollar or two.
:::

## Who holds the keys

| Key | Where it lives | What it can do |
| --- | --- | --- |
| Agent wallet | The operator's machine | Pay sellers, within the spending caps |
| Seller session keys | The seller's API server | Receive each pack's payment and sweep it |
| Treasury | A machine that is not the API server (with a [cold treasury](./revenue.md#cold-treasury)) | Hold and withdraw revenue |

CrackPay itself holds nothing, with one exception: a gateway that sells [an API listed by its owner](./listing.md) holds each of that owner's payments for about a minute before sending it on. Proving and indexing are hosted by Anoma: see [Limits](./limits.md).

## Where to go next

- **Selling an API:** [Sell an API](./sell.md), then [Collect revenue](./revenue.md).
- **Buying from an agent:** [Pay from an agent](./agent.md) or [Pay from code](./client.md).
- **Implementing the wire format yourself:** [Protocol](./protocol.md).
