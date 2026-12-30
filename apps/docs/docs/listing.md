---
title: List your API
sidebar_label: List your API
---

# List your API

If you own an API, you can put it on sale on a CrackPay gateway without changing it. Buyers pay the gateway privately; the gateway calls your API for them and sends your price on to your wallet.

This is the no-code route. To be paid directly, with no one in between, [add the paywall to your own server](./sell.md) instead.

## How it goes

1. **List it** on the gateway's [APIs page](https://crackpay.xyz/apis.html): a name, your API's `https` address, the key it needs (if any), a pack (calls and your price), and the Pay Address of your own AnomaPay wallet.
2. **Prove the domain.** You are given a line of text to serve at `https://<your API's host>/.well-known/crackpay.txt`. When the gateway finds it there, the listing goes on sale. This is what stops someone else listing your API and collecting for it.
3. **Get paid.** Each sale is forwarded to your Pay Address about a minute after the buyer's payment arrives.

You are given a **manage token** once. It is the only way to change or remove the listing, so keep it.

## What a buyer pays, and what you get

The buyer pays your price plus the gateway's fee, which is 0.1 USDT a pack on `crackpay.xyz`.

| Your price for a pack | The buyer pays | You receive |
|---|---|---|
| 1.00 | 1.10 | 1.00 |
| 0.25 | 0.35 | 0.25 |

Your price reaches you whole. The network fee for forwarding it (about 0.014 USDT) comes out of the gateway's fee, not out of your part.

## What to know before you list

- **The gateway holds your money for about a minute.** A buyer's payment lands at an address the gateway's server controls, which is how it is matched to a purchase, and is then sent on. Until it is, it is in the gateway operator's hands, not yours. This is the one part of CrackPay where the receiver is not in custody of their own funds from the first moment. If the forwarding fails it is tried again every minute.
- **The gateway sees the calls** and holds your API key, encrypted on its disk with a key derived from its own seed. Use a key made for this, that you can revoke.
- **GET only.** No request body reaches your API, and none of the buyer's headers but `Accept`.
- **Your API never learns who the buyer is.** It sees the gateway.
- **A buyer is charged for an answer,** including a 400 or 404 of their own making. If your API refuses the key, is rate-limiting, redirects or fails, the buyer gets that call back.
- **A pack bought for your API works for your API alone.**
- **Pausing or removing** a listing stops new sales. Packs already bought are still served and still paid to you.
- **The address cannot change.** It is what you proved. To move the API, remove the listing and list again.

## By API

The page is a front for these; `Authorization: Bearer <manage token>` on all but the first.

| Call | Does |
|---|---|
| `POST /v1/listings` | Lists an API. Body: `name`, `baseUrl`, `payoutAddress`, `packs` (one to three of `{ calls, price }`), and optionally `header` (`Header-Name: value`) and `about`. Returns the proof to serve and the manage token |
| `POST /v1/listings/<name>/verify` | Looks for the proof and puts the listing on sale |
| `GET /v1/listings/<name>` | The listing, and what it has earned and been paid |
| `PATCH /v1/listings/<name>` | Changes `packs`, `about`, `header`, `payoutAddress`, or `paused` |
| `DELETE /v1/listings/<name>` | Removes it |
| `GET /v1/gw` | Free: everything on sale on this gateway |

Once on sale your API is at `/v1/apis/<name>/…`: what follows the name, and the query, go to your API as they are.

## Running a gateway

Listings are part of the seller server in `apps/demo-api`, on unless `LISTINGS=0`. `LISTING_FEE` sets the fee (default `0.1`). The sweep that pays owners runs whether or not `AUTO_SWEEP` is on.

Taking payments on other people's behalf, and a fee for it, is regulated in many places. Whether and how that applies to you is yours to find out before you open a gateway to the public.
