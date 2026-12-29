---
id: client
title: Pay from code
---

```ts
import { anomaWallet, createClient } from "@crackpay/client";

const client = createClient({
  wallet: anomaWallet(keyring),
  caps: { maxPackPrice: "0.25", dailyLimit: "1" },
});
const response = await client.fetch("https://api.example.com/v1/price/BNB");
```

`client.fetch` behaves like `fetch`. When the API answers 402 it checks the offer against the caps, pays, and retries.

## What the client will not do

- **Pay an offer it does not recognise.** The token contract must match the one its own backend configuration names, and the chain, token and scheme must be the ones it supports.
- **Pay over a cap.** It throws `SpendingRefusedError`. The daily limit counts fees, and counts payments whose outcome was lost.
- **Pay twice for one session.** A purchase is written to a local ledger before any money moves, and a transfer whose outcome was lost is looked up on the network before anything is retried.

## Errors

| Error | Meaning |
| --- | --- |
| `SpendingRefusedError` | A cap or the allow-list blocked the purchase. Nothing was spent |
| `InsufficientFundsError` | The wallet cannot cover the pack and its fee. It carries the Pay Address to fund |
| `PaymentPendingError` | A payment was sent but the seller has not credited it yet. Do not pay again; call again later |
| `PaymentFailedError` | The network rejected the transfer. Nothing was spent, and the next call gets a fresh offer |
