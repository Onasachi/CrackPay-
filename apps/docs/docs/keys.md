---
id: keys
title: Keys and safety
---

## Seeds are wallet keys

Seeds live in `.crackpay/keys/` with owner-only permissions, and that folder is ignored by git. Set `CRACKPAY_HOME` to keep them elsewhere. A seed is the only copy of its wallet: back it up.

## Encrypted seeds

With `CRACKPAY_PASSPHRASE` set (12 characters or more), a new seed is stored encrypted with scrypt and AES-256-GCM. To encrypt one that already exists:

```bash
pnpm spike:encrypt-seed <name>
```

`CRACKPAY_PASSPHRASE_FILE` reads the passphrase from a file instead.

:::caution
There is no recovery: losing the passphrase loses the wallet.
:::

On a server the passphrase must be available to the process, so there it protects disks, volumes and backups, not a live break-in. That is what the [cold treasury](./revenue.md#cold-treasury) is for.

## The agent's ledger is local

The purchase log stays on the operator's machine; no CrackPay service exists to receive it.

## The seller page is guarded by one token

`/seller` and its API accept a single access token, compared in constant time. Treat it like a password and serve the page over HTTPS only.
