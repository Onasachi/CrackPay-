---
title: Resell an outside API
sidebar_label: Resell an outside API
---

# Resell an outside API

This page is for a gateway's operator reselling an API on an account of their own. An API's owner who wants to sell it here themselves should [list it](./listing.md).

An API that has not added CrackPay cannot be paid with it: there is nothing on its side to make an offer or see a payment. The gateway is the way round that. You list the API on your own CrackPay seller, buyers pay **you** privately, and your server calls the API for them.

```
buyer ──shielded payment──▶ your seller ──your own account──▶ the outside API
```

- The outside API needs no change and never learns who the buyer is. It sees your server.
- If it needs a key, the key is yours, stays on your server, and is never shown to a buyer.
- It is not open to any address a buyer names. Only the APIs you list are served.

## List an API

Settings on the seller's server (in `deploy/crackpay.env`):

```
GATEWAY_APIS=coingecko=https://api.coingecko.com/api/v3,weather=https://api.open-meteo.com/v1
GATEWAY_COINGECKO_HEADER=x-cg-demo-api-key: your-key
GATEWAY_COINGECKO_CALLS=2
GATEWAY_COINGECKO_ABOUT=Crypto prices from CoinGecko
```

| Setting | Meaning |
|---|---|
| `GATEWAY_APIS` | `name=baseUrl` pairs, comma-separated. A name is lower-case letters, digits and dashes |
| `GATEWAY_<NAME>_HEADER` | A header sent with every call, for your key: `Header-Name: value` |
| `GATEWAY_<NAME>_CALLS` | How many of a pack's calls one request uses. Default 1 |
| `GATEWAY_<NAME>_ABOUT` | A line for the catalog |

In the setting names the API's name is upper-cased and its dashes become underscores.

Each API is then sold at `/v1/gw/<name>/…`: whatever follows the name, and the query, go to the outside API as they are.

```
GET https://your-seller/v1/gw/coingecko/simple/price?ids=binancecoin&vs_currencies=usd
  → https://api.coingecko.com/api/v3/simple/price?ids=binancecoin&vs_currencies=usd
```

`GET /v1/gw` is free and lists what you sell, with each API's address and cost, never its key.

## Pricing

The gateway uses your seller's packs. One pack covers your own endpoints and every listed API. To charge more for an API that costs you more, make a request to it use more of the pack with `GATEWAY_<NAME>_CALLS`: at 2, a 25-call pack buys 12 requests to it.

## What a buyer is charged for

| The outside API answers | The buyer gets | Charged |
|---|---|---|
| 2xx | The answer, as it came | Yes |
| 400, 404 and other errors of the buyer's own making | The error, as it came | Yes |
| 401, 403, 429: your key refused or over its limit | `502 upstream_refused` | No |
| 5xx, a redirect, no answer in 20 seconds, more than 1 MB | `502` | No |

Answers about your account (a refused key, a limit) are never passed on, since they can describe it.

## Limits

- **GET only.** No request body and none of the buyer's headers but `Accept` reach the outside API.
- **You are the outside API's customer.** Its bill and its rate limit are yours, and its terms decide whether you may resell it. Read them before you list it.
- **You can see the calls.** The payment is shielded; the requests pass through your server, as with any proxy.
- **No caching.** Every paid request is a request to the outside API.

## From a chat app

The [hosted connector](./connector.md) has a tool, `apis`, that lists what its own seller's gateway sells, so a user can ask "what can I pay for here?" and then use `quote` and `call` on those URLs like any other.
