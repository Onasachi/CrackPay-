---
title: Connect by URL
sidebar_label: Connect by URL
---

# Connect by URL

For chat apps that add tools by address, CrackPay runs a hosted connector:

```
https://crackpay.xyz/mcp
```

In Claude: **Settings → Connectors → Add custom connector**, paste the address, and leave the sign-in fields empty. There is no account.

## What it does, and what it cannot do

The hosted connector **holds no wallet and no keys**. It can read a seller's price and, once a pack is paid for, make the calls. It cannot pay: that step is yours, from a wallet only you control.

| Step | Who does it |
|---|---|
| Ask the seller for a price | The connector (`quote`) |
| Pay the pack | **You**, on the pay page |
| Claim the pack and call the API | The connector (`call`) |

If you want an agent that pays by itself inside limits you set, run [the local MCP server](./agent.md) instead. Its wallet sits on your own machine.

## Paying

`quote` returns a link to the pay page. It shows the pack's price and gives two ways to pay it.

**A passkey wallet in your browser.** Choose *Create a wallet* and your device makes a passkey. The wallet's key is derived from that passkey on your device, after your fingerprint, face or PIN, and lives only in the page's memory. It is never sent to CrackPay or to anyone else. Fund the wallet once by sending shielded USDT to its Pay Address from [AnomaPay](https://anomapay.app); after that a pack is one tap and one confirmation.

**Any other AnomaPay wallet.** Copy the amount and the Pay Address from the page and send the payment from the wallet you already use.

Either way the payment takes about 20 seconds to prove. Then tell the assistant you have paid.

## What to know about the passkey wallet

- **It is a wallet of its own.** A passkey belongs to the site it was made on, so a passkey made here cannot open a wallet made at anomapay.app, or the other way round.
- **The passkey is the only key.** There is no recovery phrase and nobody who can reset it. If the passkey is deleted, what the wallet holds is lost. Keep small amounts in it, and use *Send from this wallet* on the pay page to move funds out.
- **It needs a passkey provider that can derive keys** (the WebAuthn PRF extension): iCloud Keychain, Google Password Manager and recent security keys can. The page says so when one cannot.
- **It works on one site.** A passkey made on `crackpay.xyz` works only there. Another operator's copy of this page is another wallet.

## Tools

| Tool | What it does |
|---|---|
| `apis` | Lists what is on sale through this seller's gateway: APIs [listed by their owners](./listing.md) and APIs the seller [resells](./gateway.md). None of them takes CrackPay itself. Spends nothing. |
| `quote` | Returns the packs on sale for a URL, a session ID, a shielded Pay Address made for this purchase, and a pay link for each pack. Spends nothing. An offer stays open for 10 minutes. |
| `call` | Calls the URL. Give the session ID on the first call after paying; it returns a token for the calls that follow, and the calls left. |

The pay link carries the amount and the address after the `#`, which browsers do not send to any server. It never carries the session ID: whoever holds that can use the pack.

## Limits

- **Sellers.** The connector at `crackpay.xyz` works with any API that has put CrackPay on its endpoints: give it the API's `https` URL. For an API that has not, it works only if the API is on a gateway, [listed by its owner](./listing.md) or [resold by the gateway's operator](./gateway.md), and it passes nothing on from a site that does not answer as a CrackPay seller. An operator can also limit a connector to a list of sellers.
- **Check the seller.** A seller's name and price are its own claims, and anyone can run one. Look at the address and the price before you pay, as you would on any checkout page.
- **Privacy.** The connector's operator can see which URLs are called through it, as any proxy can. The payment itself is shielded either way. The local MCP server has no such middleman.
- **No spending rules.** Every pack is approved by you by hand, so the local server's price and daily limits do not apply here.

## Run your own

The connector is part of the website server in `apps/web`. Three settings:

| Setting | Meaning | Default |
|---|---|---|
| `CONNECTOR_SELLERS` | Hosts it may call, comma-separated. Add `*` for any CrackPay seller on the public internet | `crackpay.xyz` |
| `CONNECTOR_UPSTREAMS` | `host=address` pairs for a seller it reaches by another address | none |
| `SITE_URL` | Where the pay page is served | `https://crackpay.xyz` |
