---
id: agent
title: Pay from an agent
---

Add the MCP server to any MCP client. The wallet is created on your machine and its keys never leave it.

This is the version that pays by itself, inside limits you set. If your chat app only adds tools by address, see [Connect by URL](./connector.md): there you approve each pack by hand.

To pay the live sample API, allow `crackpay.xyz` as a seller and ask your agent to call `https://crackpay.xyz/v1/price/BNB`.

```json
{
  "mcpServers": {
    "crackpay": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/path/to/CrackPay-", "mcp"],
      "env": {
        "CRACKPAY_MAX_PACK_PRICE": "0.25",
        "CRACKPAY_DAILY_LIMIT": "1",
        "CRACKPAY_ALLOWED_SELLERS": "crackpay.xyz"
      }
    }
  }
}
```

## Tools

| Tool | What it does |
| --- | --- |
| `wallet_status` | Shielded balance, the Pay Address to fund, and the caps in force |
| `quote` | What a URL costs and whether the caps allow it. Spends nothing |
| `pay_and_call` | Calls the URL, buying a pack first if one is needed and allowed |
| `spending_report` | Purchases, calls left, and how much of the daily limit remains |

## Settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `CRACKPAY_MAX_PACK_PRICE` | Most to pay for one pack, fee excluded | `0.25` |
| `CRACKPAY_DAILY_LIMIT` | Most to commit in any 24 hours, fees included | `1` |
| `CRACKPAY_ALLOWED_SELLERS` | Comma-separated hosts the agent may buy from | any |
| `CRACKPAY_AGENT` | Which keyring to use | `agent` |
| `CRACKPAY_HOME` | Where keys and the purchase log are kept | `.crackpay` in the repository |

## Why the caps hold

The caps live in the server's environment. The model can read them but has no tool that changes them, so a prompt injection in an API response cannot raise the limit. Three rules are checked before any payment:

1. The seller is on the allow-list.
2. The pack costs no more than the per-pack cap.
3. The purchase with its fee fits in what is left of the daily limit.

## Funding the wallet

Run `wallet_status` (or `pnpm spike:wallet agent`) to get the wallet's Pay Address, then send shielded USDT on BNB Smart Chain to it from [anomapay.app](https://anomapay.app). The agent can spend from the wallet but has no tool to fund it: topping up is the operator's decision.

## Try it without an MCP client

```bash
cd packages/mcp
CRACKPAY_ALLOWED_SELLERS=crackpay.xyz npx tsx scripts/smoke.ts https://crackpay.xyz/v1/price/BNB
```

That lists the tools, reads the wallet and quotes the price, spending nothing. Add `--pay --calls 2` to buy a pack and make two calls.
