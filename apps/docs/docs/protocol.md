---
id: protocol
title: Protocol
---

Scheme `anoma-shielded-prepaid`. An unpaid request gets:

```http
HTTP/1.1 402 Payment Required
WWW-Authenticate: CrackPay
```

```json
{
  "crackpay": 1,
  "error": "payment_required",
  "offer": {
    "scheme": "anoma-shielded-prepaid",
    "seller": "my-api",
    "sessionId": "…",
    "payTo": "…",
    "network": "bsc",
    "token": { "symbol": "USDT", "address": "0x55d3…7955", "decimals": 18 },
    "packs": [{ "id": "starter", "calls": 25, "price": "0.25", "amount": "250000000000000000" }],
    "expiresAt": "…"
  }
}
```

`payTo` is a Pay Address used for this session only.

## The flow

1. The buyer pays one pack's `amount` to `payTo` with an AnomaPay shielded transfer.
2. The buyer repeats the request with `X-CrackPay-Session: <sessionId>`.
3. Once the seller sees the payment, it serves the call and returns `X-CrackPay-Token`.
4. Later calls send `Authorization: CrackPay <token>`. Each response carries `X-CrackPay-Calls-Remaining`.

## 402 reasons

| `error` | Meaning |
| --- | --- |
| `payment_required` | No credentials. A fresh offer is attached |
| `payment_pending` | The session exists but its payment has not been seen yet. Retry |
| `pack_exhausted` | The pack is used up. A fresh offer is attached |
| `offer_expired` | The offer lapsed unpaid. Offers last 10 minutes, with 15 more for a payment already in flight |
| `unknown_session`, `invalid_token` | Bad credentials. A fresh offer is attached |

A `503` with `payment_backend_unavailable` means the seller could not reach the payment network. Nothing is owed; retry shortly.

A `503` with `too_many_open_offers` means the seller is opening offers as fast as the network lets it register them. Nothing is owed; the `Retry-After` header says when to ask again.

## What the token is

The token only names the session; the call count lives with the seller. A stolen token can spend the calls left on one pack and nothing more. A token lasts one hour; after that the buyer presents the session ID again and gets a new one.
