# CrackPay

A shielded pay-per-call rail for AI agents, built on AnomaPay's shielded pool
on BNB Smart Chain. An API answers unpaid requests with HTTP 402; an agent buys
a pack of calls with one shielded payment and then spends it instantly.

Status: live on BNB Smart Chain mainnet. A seller can paywall an API and an
agent can pay it through MCP. A public copy runs at
https://crackpay.xyz with a cold treasury: it has taken a real
payment from an agent and swept it, by itself, to a wallet whose key is not on
the server. It has also sold a pack for an API listed by its owner and
forwarded the owner's price to the owner's wallet. Not yet run: payout from a hot treasury to an ordinary wallet, and
the Express adapter.

### What is real and what is sample

| Part | Status |
| --- | --- |
| Payments, sweeps, fees | Real USDT on BNB Smart Chain mainnet. AnomaPay has no testnet |
| The 402 offers, sessions, call metering, spending caps | Real, running on the live server |
| Prices returned by the demo API (`/v1/price/<symbol>`) | **Sample data.** Deterministic placeholders, marked `"sample": true` in every response |
| Answers from the gateway (`/v1/gw/<name>/…`) | Real: fetched from the outside API at the time of the call. None is listed on the live server until its operator adds one |
| The chain in `pnpm test` | **A fake.** Unit tests do not touch the network |
| Proving and indexing | Hosted by Anoma, not by CrackPay |

## Layout

| Package | What it is |
| --- | --- |
| `packages/core` | AnomaPay API clients, keyrings, balance and transfer helpers, the wire protocol types |
| `packages/verifier` | Holds the seller's seed, gives each session its own Pay Address, validates what arrives |
| `packages/server` | The paywall: 402 offers, session claims, access tokens, call metering |
| `packages/client` | `fetch` for paid APIs: handles the 402, checks spending caps, pays, retries |
| `packages/mcp` | MCP server over the client: `wallet_status`, `quote`, `pay_and_call`, `spending_report` |
| `apps/demo-api` | A sample market-data API behind the paywall, with the seller's revenue view at `/seller` |
| `apps/web` | The website: the landing page, the built docs under `/docs/`, the hosted connector at `/mcp` and the pay page with its passkey wallet. Holds no keys |
| `apps/docs` | The documentation, a Docusaurus site built to static files |
| `packages/spike` | Scripts that prove the headless flow against the live services |

## Selling an API

```ts
const verifier = createVerifier({ masterSeed });
const paywall = createPaywall({
  seller: "my-api",
  verifier,
  store: new SqliteSessionStore("sessions.sqlite"),
  packs: [{ id: "starter", calls: 25, price: "0.25" }],
});
app.use("/v1/*", paywall.hono()); // or paywall.express()
```

### Listing an API without adding CrackPay to it

The demo seller is also a **gateway** where an API's own owner can put it on sale with no code: `POST /v1/listings` (or the form at `/apis.html`) with the API's address, a price and the Pay Address of their own wallet, then a line of text served from `/.well-known/crackpay.txt` on the API's domain to prove it is theirs. Buyers pay the owner's price plus the gateway's fee (`LISTING_FEE`, default 0.1 USDT a pack) at `/v1/apis/<name>/…`, and each payment is forwarded in one transfer: the owner's price, whole, to the owner; the rest, less the network fee, to the treasury. **For about a minute between the two the gateway holds the owner's money**: that is the one place in CrackPay where a receiver is not in custody of their own funds from the start. The owner's API key is stored encrypted; the listing is managed with a token of which only a hash is kept. See `apps/demo-api/src/listings.ts` and the docs page "List your API". `LISTINGS=0` turns it off.

This has run once on mainnet, on 31 December 2026: a 0.15 USDT pack bought through the connector for a listing of `https://remesso.xyz/api`, forwarded in one transfer as 0.05 to the owner, 0.085502 to the treasury and 0.014498 in network fee. See "Limits" in the docs.

### Reselling an API that has not added CrackPay

An API with no CrackPay on it cannot be paid with it. The demo seller has a **gateway** for that: the operator lists outside APIs (`GATEWAY_APIS=name=baseUrl,…`, with a key in `GATEWAY_<NAME>_HEADER` if one is needed), buyers pay the seller privately, and the seller calls the outside API from its own account at `/v1/gw/<name>/…`. The outside API sees the seller, never the buyer. Only listed APIs are served, by GET; a call that fails on the operator's side is not charged; `GATEWAY_<NAME>_CALLS` makes a request use more of a pack. The operator is the outside API's customer and its terms decide whether it may be resold. See `apps/demo-api/src/gateway.ts` and the docs page "Resell an outside API".

## Buying from an agent

Add the MCP server to an MCP client. The spending caps are set here, in the
server's environment, where nothing the model reads can change them:

```json
{
  "mcpServers": {
    "crackpay": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/crackpay", "mcp"],
      "env": {
        "CRACKPAY_MAX_PACK_PRICE": "0.25",
        "CRACKPAY_DAILY_LIMIT": "1",
        "CRACKPAY_ALLOWED_SELLERS": "localhost:8402"
      }
    }
  }
}
```

| Variable | Meaning | Default |
| --- | --- | --- |
| `CRACKPAY_MAX_PACK_PRICE` | Most to pay for one pack, fee excluded | `0.25` |
| `CRACKPAY_DAILY_LIMIT` | Most to commit in any 24 hours, fees included | `1` |
| `CRACKPAY_ALLOWED_SELLERS` | Comma-separated hosts the agent may buy from | any |
| `CRACKPAY_AGENT` | Which keyring to use | `agent` |

Fund the agent by sending shielded USDT on BNB Smart Chain to the Pay Address
that `wallet_status` (or `pnpm spike:wallet agent`) prints.

Or use the client directly:

```ts
const client = createClient({
  wallet: anomaWallet(keyring),
  caps: { maxPackPrice: "0.25", dailyLimit: "1" },
});
const response = await client.fetch("https://api.example.com/v1/price/BNB");
```

What the client will not do:

- Pay an offer whose token contract differs from the one its own backend
  config names, or that asks for another chain, token or scheme.
- Pay over a cap. The daily limit counts fees, and counts payments whose
  outcome was lost.
- Pay twice for one session. A payment the seller has not credited yet is
  claimed again on the next call, never repaid.

The purchase log and the session tokens are kept in
`.crackpay/agents/<name>/ledger.json`, on the operator's machine only.

### Connecting by URL

Chat apps that add tools by address can use the hosted connector at `https://crackpay.xyz/mcp`. It holds no wallet and cannot pay: it returns the price and a link to a pay page, the user pays there, and it then makes the calls.

The pay page (`/pay.html`) offers a **passkey wallet**: the key is derived in the browser from a passkey (the WebAuthn PRF extension, through the SDK's `createUserKeyringFromPasskey`), lives only in the page's memory, and is never sent to any server. The user funds it once from AnomaPay. The page also shows the amount and address to pay from any other AnomaPay wallet.

| | Local MCP server | Hosted connector |
|---|---|---|
| Who pays | The agent, inside the operator's limits | The user, by hand, each pack |
| Where the key is | A seed file on the operator's machine | A passkey on the user's device |
| Sellers | Any the operator allows | Any API that has added CrackPay (an operator can limit a connector to a list) |
| Who sees which URLs are called | Nobody but the seller | The connector's operator too |

## Protocol

1. `GET /resource` with no credentials returns **402** and an offer: chain,
   token, packs, a session ID, a Pay Address unique to that session, an expiry.
2. The buyer sends one pack's amount to that Pay Address as a shielded transfer.
3. `GET /resource` with `X-CrackPay-Session: <id>` returns 200 and an
   `X-CrackPay-Token` header once the payment is found. Until then it returns
   402 `payment_pending` with the amount received so far.
4. `GET /resource` with `Authorization: CrackPay <token>` is served at once.
   `X-CrackPay-Calls-Remaining` counts down; at zero the reply is a new offer.

Rules the paywall enforces:

- A payment counts only if it is the offered token, held by the real
  forwarder, and spendable only by the session's keyring.
- A session credits once. The call count lives in the seller's store, so a
  copied token cannot mint calls. Tokens are bound to one seller and last an
  hour; the session ID renews them.
- Offers last 10 minutes, and a payment still proving is credited for 15
  minutes after that. Expired sessions are kept, not deleted: the session ID is
  the only way to re-derive the keyring a late payment went to.
- A call whose handler returns 5xx is refunded.

Try it:

```bash
pnpm demo:api                                   # http://localhost:8402
curl -i localhost:8402/v1/price/BNB             # 402 + offer
pnpm spike:transfer --to <offer.payTo> --amount 0.25 --send
curl -i -H "X-CrackPay-Session: <offer.sessionId>" localhost:8402/v1/price/BNB
```

## Collecting revenue

Each session is paid into its own keyring. `verifier.sweep(sessionId)` moves a
session's payment to the seller's treasury keyring, and `verifier.payout()`
withdraws from the treasury to an ordinary wallet.

```bash
pnpm demo:sweep            # price every sweep, send nothing
pnpm demo:sweep --send     # sweep sessions where the fee is under 10%
```

The network fee is flat, about 0.014 USDT per transfer whatever the amount. A
buyer pays it once per pack, and the seller pays it again to sweep that pack.
On a 0.05 pack that would be 27% of the sale, so packs are priced in quarters
and dollars, not cents: the sweep costs about 5% of a 0.25 pack and about 1.3%
of a 1 USDT pack. The demo API sells 25 calls for 0.25 and 150 for 1.00. Small sessions can be left where
they are; their funds stay recoverable from the seed.

```bash
pnpm test        # paywall tests, against a fake chain
pnpm typecheck
```

### Cold treasury

The API server's seed can spend whatever it holds, so a break-in there costs the
seller everything that has been swept. A cold treasury removes that: sweeps go to
a wallet whose seed is kept somewhere else.

```bash
# on a machine that is not the API server
pnpm spike:wallet treasury          # makes the wallet, prints its Pay Address

# on the API server
TREASURY_PAY_ADDRESS=<that Pay Address> pnpm demo:api
TREASURY_PAY_ADDRESS=<that Pay Address> pnpm demo:sweep --send

# back on the first machine
pnpm spike:wallet treasury                                         # the balance
pnpm spike:transfer --from treasury --to 0x… --amount 1 --send     # withdraw to an ordinary wallet
```

In code it is `createVerifier({ masterSeed, treasuryPayAddress })`. With it set,
the server cannot see the treasury's balance, `payout()` refuses, and a mistyped
address stops the server from starting.

### Automatic sweep

With a cold treasury the demo API sweeps by itself: every minute it moves each
newly paid session to the treasury, so the server's seed guards about a minute of
revenue rather than all of it. In your own server:

```ts
createSweeper({ verifier, store, intervalMs: 60_000, maxFeePercent: 10 }).start();
```

| Setting (demo API) | Default | Meaning |
| --- | --- | --- |
| `AUTO_SWEEP` | on with a cold treasury, off without | `1` or `0` to force it |
| `SWEEP_INTERVAL_SECONDS` | 60 | How often to look for paid sessions |
| `SWEEP_MAX_FEE_PERCENT` | 10 | Leave a payment in place when the fee would take more than this |

A payment too small to be worth the fee stays on the server; so does one paid in
the last minute. A sweep that fails is tried again on the next pass, and cannot
be paid twice. The sweeper is covered by tests against a fake chain; it has not
yet moved real funds.

### Encrypted seeds

Seed files are plain by default, protected by file permissions only. With a
passphrase they are stored encrypted (scrypt, AES-256-GCM) and cannot be opened
without it:

```bash
read -s CRACKPAY_PASSPHRASE && export CRACKPAY_PASSPHRASE   # typed, not shown, not in shell history
pnpm spike:wallet treasury             # a new seed is written encrypted from the start
pnpm spike:encrypt-seed agent          # encrypts an existing plain seed, then removes the plain file
```

`CRACKPAY_PASSPHRASE_FILE` names a file to read it from instead. The passphrase
must be at least 12 characters, and there is no recovery: losing it loses the
wallet. This matters most for the cold treasury, whose seed should be encrypted
and kept off any server. On a server the passphrase has to be available to the
process, so there it protects disks, volumes and backups, not a live break-in.

## Website and live API

```bash
pnpm demo:api     # sample API on :8402; prints the token for its /seller page
pnpm docs:build   # builds the docs (Docusaurus) to static files, once
pnpm web          # site on :8400, docs under /docs/, connector at /mcp, pay page at /pay.html
pnpm docs:dev     # or: the docs alone with live reload on :8401
```

A live copy runs at https://crackpay.xyz: the site, and the paywalled sample API
at `/v1/price/<symbol>`. Any agent can pay it from its own wallet by allowing the
seller `crackpay.xyz`. There is no hosted wallet (the gateway's one-minute hold of a listed API's payments aside): the website is
static and holds no keys, the agent's keys stay with its operator, and the seller's
stay on the seller's server.

A run against that server on 28 December 2026, from an agent wallet on a laptop:

| Step | Result |
| --- | --- |
| Agent buys the starter pack through MCP | 0.25 USDT plus 0.0138 fee; first call answered after 41 s |
| Second call on the same pack | answered in 0.3 s |
| Server sweeps the session to the cold treasury, unprompted | 0.2368 USDT arrived; the sweep cost 5.3% of the sale |

The purchase is transaction
`0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11`.

The seller view at `/seller` shows revenue, packs sold, calls served and the
treasury balance. Set `SELLER_ADMIN_TOKEN` to fix its access token; otherwise a
random one is printed at startup.

## What an observer sees

Read from a public BSC node, a CrackPay purchase is a call from Anoma's relayer
to the protocol contract with zero value and no ERC-20 transfer events: no
buyer, no seller, no amount. The number of events does vary with the number of
resources in the transfer. The live purchase above has 9 events, all from the
protocol contract, and none is a token transfer.

## Spike

Needs Node 22+ and pnpm.

```bash
pnpm install
pnpm spike:health             # hosted services reachable, BSC live
pnpm spike:wallet [name]      # create/load a keyring, show Pay Address and balance
pnpm spike:sessions [count]   # time per-session receiving keyrings
pnpm spike:transfer --to seller --amount 0.05            # dry run: build + fee quote
pnpm spike:transfer --to seller --amount 0.05 --send     # spends real funds
```

There is no BSC testnet deployment: every chain the backend serves is mainnet.
Fund a keyring by sending shielded USDT on BNB Smart Chain to its Pay Address
from [anomapay.app](https://anomapay.app/).

## Keys

Seeds live in `.crackpay/keys/*.seed` (gitignored, mode 0600). A seed is the
only copy of its keyring: anyone who reads it can spend the funds, and deleting
it loses them. Set `CRACKPAY_HOME` to keep them elsewhere.

## What differs from the Anoma docs

Verified against the live services on 2026-12-26.

- **Hosts.** `backend.anoma.money`, `indexer.anoma.money` and
  `envio.anoma.money` do not resolve. The live services are
  `https://pay.v2.prod.heliax.app` (backend) and
  `https://galileo.v2.prod.heliax.app` (indexer), and they answer without
  credentials.
- **API clients.** `@anomaorg/anoma-app-sdk` removed `IndexerClient` and
  `TransferBackendClient` in v1.0. `packages/core/src/api.ts` replaces them,
  written against the v2 wire format anomapay.app uses.
- **Initialisation.** `initWasm()` is now `initSdk()`, and it fails on Node
  because it fetches a `file:` URL. Use `initAnoma()` from `@crackpay/core`.
- **Unknown discovery keys** get a 401 from the indexer, not a 404.
- **No Envio.** Spent resources come from the indexer's
  `/nullifying-transactions`.
