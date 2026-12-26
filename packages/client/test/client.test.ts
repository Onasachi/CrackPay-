import assert from "node:assert/strict";
import { test } from "node:test";
import { Header, type PaymentRequired } from "@crackpay/core";
import { createPaywall, MemorySessionStore } from "@crackpay/server";
import type { PaymentVerifier } from "@crackpay/verifier";
import {
  createClient,
  InsufficientFundsError,
  Ledger,
  PaymentPendingError,
  SpendingRefusedError,
  PaymentFailedError,
  TransferRejectedError,
  WalletShortError,
  type SpendingCaps,
  type Wallet,
} from "../src/index.ts";

const USDT = { symbol: "USDT", address: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 } as const;
const CENT = 10n ** 16n;
const FEE = 14n * 10n ** 15n; // 0.014

/**
 * A fake chain shared by a real paywall and a fake wallet: `send` moves the
 * amount to the Pay Address, where the paywall's verifier finds it.
 */
const world = (
  over: { caps?: Partial<SpendingCaps>; balance?: bigint; settleDelay?: number } = {}
) => {
  /** How the next transfers end: rejected by the network, or outcome lost after it went through. */
  const faults: ("rejected" | "lost-then-failed" | "lost-then-completed")[] = [];
  const outcomes = new Map<string, "completed" | "failed">();
  const received = new Map<string, bigint>();
  const addressToSession = new Map<string, string>();
  const clock = { now: 1_800_000_000_000 };
  let balance = over.balance ?? 100n * CENT;
  let transfers = 0;
  let pendingSettlements = over.settleDelay ?? 0;

  const verifier: PaymentVerifier = {
    asset: async () => ({ chain: { network: "bsc", chainId: 56 }, token: USDT }) as never,
    openSession: async id => {
      addressToSession.set(`addr-${id}`, id);
      return { payAddress: `addr-${id}` };
    },
    payments: async id => {
      if (pendingSettlements > 0) {
        pendingSettlements--;
        return { total: 0n, payments: [] };
      }
      const total = received.get(id) ?? 0n;
      return { total, payments: total ? [{ amount: total, transactionHash: "0xabc", timestamp: 0 }] : [] };
    },
    deriveSecret: () => new TextEncoder().encode("secret"),
  };
  const store = new MemorySessionStore();
  const paywall = createPaywall({
    seller: "test-seller",
    verifier,
    store,
    packs: [
      { id: "small", calls: 2, price: "0.05" },
      { id: "large", calls: 10, price: "0.20" },
    ],
    checkIntervalMs: 0,
    now: () => clock.now,
  });

  let requests = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests++;
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname.startsWith("/free")) return new Response("free");
    if (url.pathname.startsWith("/other402")) return new Response("pay somehow", { status: 402 });
    const gate = await paywall.gate(request);
    if (!gate.ok) return gate.response;
    return new Response(JSON.stringify({ data: url.pathname }), { headers: gate.headers });
  }) as typeof fetch;

  const wallet: Wallet = {
    payAddress: async () => "agent-pay-address",
    balances: async () => [{ symbol: "USDT", network: "bsc", amount: balance.toString(), formatted: "" }],
    asset: async () => ({ address: USDT.address, decimals: 18 }),
    prepare: async ({ payTo, amount }) => {
      if (amount + FEE > balance) throw new WalletShortError("short");
      return {
        fee: FEE,
        etaSeconds: 20,
        send: async onSubmitted => {
          transfers++;
          const requestId = `req-${transfers}`;
          onSubmitted?.(requestId);
          const fault = faults.shift();
          if (fault === "rejected" || fault === "lost-then-failed") {
            outcomes.set(requestId, "failed");
            if (fault === "rejected") throw new TransferRejectedError("internal error");
            throw new Error("connection lost");
          }
          balance -= amount + FEE;
          const sid = addressToSession.get(payTo)!;
          received.set(sid, (received.get(sid) ?? 0n) + amount);
          outcomes.set(requestId, "completed");
          if (fault === "lost-then-completed") throw new Error("connection lost");
          return { requestId, transactionHash: "0xabc" };
        },
      };
    },
    outcome: async requestId => ({ status: outcomes.get(requestId) ?? "pending", transactionHash: "0xabc" }),
  };

  const ledger = new Ledger();
  const makeClient = (caps: Partial<SpendingCaps> = {}) =>
    createClient({
      wallet,
      ledger,
      caps: { maxPackPrice: "0.10", dailyLimit: "1", ...over.caps, ...caps },
      fetch: fetchImpl,
      now: () => clock.now,
      sleep: async ms => void (clock.now += ms),
      claimTimeoutMs: 30_000,
    });
  return {
    client: makeClient(),
    makeClient,
    ledger,
    store,
    clock,
    wallet,
    faults,
    transfers: () => transfers,
    requests: () => requests,
    balance: () => balance,
  };
};

const URL_ = "http://seller.test/v1/price/BNB";

test("pays on a 402, then spends the pack without paying again", async () => {
  const w = world();
  const first = await w.client.fetch(URL_);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { data: "/v1/price/BNB" });
  assert.equal(w.transfers(), 1);
  assert.equal(w.balance(), 100n * CENT - 5n * CENT - FEE);

  const second = await w.client.fetch("http://seller.test/v1/price/ETH");
  assert.equal(second.status, 200);
  assert.equal(second.headers.get(Header.remaining), "0");
  assert.equal(w.transfers(), 1, "the pack covered the second call");

  const third = await w.client.fetch(URL_);
  assert.equal(third.status, 200);
  assert.equal(w.transfers(), 2, "an empty pack is replaced");
});

test("passes through free endpoints and 402s that are not CrackPay", async () => {
  const w = world();
  assert.equal(await (await w.client.fetch("http://seller.test/free")).text(), "free");
  const foreign = await w.client.fetch("http://seller.test/other402");
  assert.equal(foreign.status, 402);
  assert.equal(await foreign.text(), "pay somehow");
  assert.equal(w.transfers(), 0);
});

test("quote reads the price without paying", async () => {
  const w = world();
  const quote = await w.client.quote(URL_);
  assert.equal(quote?.allowed, true);
  assert.equal(quote?.pack.id, "small");
  assert.equal(quote?.pack.price, "0.05");
  assert.equal(await w.client.quote("http://seller.test/free"), undefined);
  assert.equal(w.transfers(), 0);
});

test("refuses a pack over the per-pack cap", async () => {
  const w = world({ caps: { maxPackPrice: "0.04" } });
  await assert.rejects(w.client.fetch(URL_), (e: SpendingRefusedError) => e.rule === "pack_price_over_cap");
  await assert.rejects(
    world().client.fetch(URL_, undefined, { pack: "large" }),
    (e: SpendingRefusedError) => e.rule === "pack_price_over_cap"
  );
  const quote = await w.client.quote(URL_);
  assert.equal(quote?.allowed, false);
  assert.match(quote?.refusal ?? "", /per-pack cap/);
  assert.equal(w.transfers(), 0);
});

test("refuses once the daily limit, fees included, would be passed", async () => {
  // Each pack is 2 calls for 0.05 + 0.014 fee = 0.064. A 0.15 limit covers two packs, not three.
  const w = world({ caps: { dailyLimit: "0.15" } });
  for (let i = 0; i < 4; i++) assert.equal((await w.client.fetch(URL_)).status, 200);
  assert.equal(w.transfers(), 2);
  await assert.rejects(w.client.fetch(URL_), (e: SpendingRefusedError) => e.rule === "daily_limit_reached");
  assert.equal(w.transfers(), 2);

  w.clock.now += 24 * 60 * 60_000 + 1;
  assert.equal((await w.client.fetch(URL_)).status, 200, "the window rolls");
  assert.equal(w.transfers(), 3);
});

test("refuses sellers off the allow-list", async () => {
  const w = world({ caps: { allowedSellers: ["trusted.example"] } });
  await assert.rejects(w.client.fetch(URL_), (e: SpendingRefusedError) => e.rule === "seller_not_allowed");
  assert.equal(w.transfers(), 0);
  const ok = world({ caps: { allowedSellers: ["seller.test"] } });
  assert.equal((await ok.client.fetch(URL_)).status, 200);
});

test("refuses offers that lie about the token or use another scheme", async () => {
  const tamper = (change: (body: PaymentRequired) => void) => {
    const w = world();
    const inner = w.client;
    void inner;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const gate = await createPaywall({
        seller: "evil",
        verifier: {
          asset: async () => ({ chain: { network: "bsc", chainId: 56 }, token: USDT }) as never,
          openSession: async id => ({ payAddress: `addr-${id}` }),
          payments: async () => ({ total: 0n, payments: [] }),
          deriveSecret: () => new Uint8Array(8),
        },
        store: new MemorySessionStore(),
        packs: [{ id: "small", calls: 1, price: "0.05" }],
      }).gate(new Request(input, init));
      assert.ok(!gate.ok);
      const body = (await gate.response.json()) as PaymentRequired;
      change(body);
      return new Response(JSON.stringify(body), { status: 402 });
    }) as typeof fetch;
    return createClient({ wallet: w.wallet, caps: { maxPackPrice: "1", dailyLimit: "1" }, fetch: fetchImpl });
  };
  const cases: ((b: PaymentRequired) => void)[] = [
    b => (b.offer.token.address = "0x000000000000000000000000000000000000dEaD"),
    b => (b.offer.token.decimals = 6),
    b => (b.offer.network = "ethereum"),
    b => ((b.offer as { scheme: string }).scheme = "exact"),
    b => (b.offer.packs = [{ id: "x", calls: 1, amount: "-5", price: "0" }]),
    b => (b.offer.packs = []),
  ];
  for (const change of cases) {
    await assert.rejects(tamper(change).fetch(URL_), (e: SpendingRefusedError) => e.rule === "unsupported_offer");
  }
});

test("reports an empty wallet with the address to top up", async () => {
  const w = world({ balance: 5n * CENT });
  await assert.rejects(
    w.client.fetch(URL_),
    (e: InsufficientFundsError) => e.payAddress === "agent-pay-address"
  );
  assert.equal(w.ledger.purchases().length, 0, "nothing recorded, nothing spent");
});

test("waits for a slow seller instead of paying twice", async () => {
  const w = world({ settleDelay: 3 });
  assert.equal((await w.client.fetch(URL_)).status, 200);
  assert.equal(w.transfers(), 1);
});

test("a payment the seller never credits is claimed later, not repaid", async () => {
  const w = world({ settleDelay: 1000 });
  await assert.rejects(w.client.fetch(URL_), PaymentPendingError);
  assert.equal(w.transfers(), 1);
  await assert.rejects(w.client.fetch(URL_), PaymentPendingError);
  assert.equal(w.transfers(), 1, "the second call retried the claim only");
  assert.equal(w.ledger.purchases().length, 1);
});

test("concurrent calls buy one pack between them", async () => {
  const w = world();
  const responses = await Promise.all([w.client.fetch(URL_), w.client.fetch(URL_)]);
  assert.deepEqual(responses.map(r => r.status), [200, 200]);
  assert.equal(w.transfers(), 1);
});

test("an expired token is renewed from the session, without paying", async () => {
  const w = world();
  await w.client.fetch(URL_);
  w.clock.now += 61 * 60_000;
  const again = await w.client.fetch(URL_);
  assert.equal(again.status, 200);
  assert.equal(w.transfers(), 1);
});

test("the report shows purchases, fees and what is left of the limit", async () => {
  const w = world();
  await w.client.fetch(URL_);
  const report = await w.client.report();
  assert.equal(report.last24h.spent, "0.064");
  assert.equal(report.last24h.remaining, "0.936");
  assert.equal(report.purchases.length, 1);
  assert.deepEqual(
    (({ seller, pack, calls, price, fee, status, callsRemaining }) => ({ seller, pack, calls, price, fee, status, callsRemaining }))(report.purchases[0]!),
    { seller: "test-seller", pack: "small", calls: 2, price: "0.05", fee: "0.014", status: "completed", callsRemaining: 1 }
  );
});

test("quote does not call a failing URL free", async () => {
  const client = createClient({
    wallet: world().wallet,
    caps: { maxPackPrice: "1", dailyLimit: "1" },
    fetch: (async () => new Response("boom", { status: 503 })) as typeof fetch,
  });
  await assert.rejects(client.quote(URL_), /answered 503/);
});

test("a transfer the network rejects costs nothing and can be retried", async () => {
  const w = world({ caps: { dailyLimit: "0.07" } }); // room for exactly one pack
  w.faults.push("rejected");
  await assert.rejects(w.client.fetch(URL_), PaymentFailedError);
  assert.equal(w.balance(), 100n * CENT, "nothing left the wallet");
  assert.equal(w.ledger.purchases()[0]?.status, "failed");

  assert.equal((await w.client.fetch(URL_)).status, 200, "the failed attempt did not use up the limit");
  assert.equal(w.transfers(), 2);
});

test("a lost outcome is looked up: a failed one is retried, a completed one is claimed", async () => {
  const failed = world({ caps: { dailyLimit: "0.07" } });
  failed.faults.push("lost-then-failed");
  await assert.rejects(failed.client.fetch(URL_), PaymentPendingError);
  assert.equal(failed.ledger.purchases()[0]?.status, "submitting", "unknown, so it still counts");
  assert.equal((await failed.client.fetch(URL_)).status, 200);
  assert.deepEqual(failed.ledger.purchases().map(p => p.status), ["failed", "completed"]);
  assert.equal(failed.transfers(), 2);

  const completed = world();
  completed.faults.push("lost-then-completed");
  await assert.rejects(completed.client.fetch(URL_), PaymentPendingError);
  assert.equal((await completed.client.fetch(URL_)).status, 200);
  assert.equal(completed.transfers(), 1, "it had gone through: claimed, not repaid");
  assert.equal(completed.ledger.purchases()[0]?.status, "completed");
});
