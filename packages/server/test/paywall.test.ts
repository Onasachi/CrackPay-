import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Header, type PaymentRequired } from "@crackpay/core";
import type { PaymentVerifier } from "@crackpay/verifier";
import {
  createPaywall,
  MemorySessionStore,
  SqliteSessionStore,
  type SessionStore,
} from "../src/index.ts";

const USDT = { symbol: "USDT", address: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 };
const CENT = 10n ** 16n;

/** A verifier whose "chain" is a map the test writes payments into. */
const fakeVerifier = () => {
  const paid = new Map<string, bigint[]>();
  let lookups = 0;
  const verifier: PaymentVerifier = {
    asset: async () => ({ chain: { network: "bsc", chainId: 56 }, token: USDT }) as never,
    openSession: async id => ({ payAddress: `pay-address-for-${id}` }),
    payments: async id => {
      lookups++;
      const amounts = paid.get(id) ?? [];
      return {
        total: amounts.reduce((a, b) => a + b, 0n),
        payments: amounts.map((amount, i) => ({ amount, transactionHash: `tx${i}`, timestamp: 0 })),
      };
    },
    deriveSecret: () => new TextEncoder().encode("test-secret"),
  };
  return {
    verifier,
    pay: (id: string, amount: bigint) => paid.set(id, [...(paid.get(id) ?? []), amount]),
    lookups: () => lookups,
  };
};

const setup = (store: SessionStore = new MemorySessionStore(), overrides = {}) => {
  const chain = fakeVerifier();
  const clock = { now: 1_800_000_000_000 };
  const paywall = createPaywall({
    seller: "test-seller",
    verifier: chain.verifier,
    store,
    packs: [
      { id: "small", calls: 3, price: "0.05" },
      { id: "large", calls: 10, price: "0.12" },
    ],
    checkIntervalMs: 0,
    now: () => clock.now,
    ...overrides,
  });
  const call = (headers: Record<string, string> = {}) =>
    paywall.gate(new Request("http://seller.test/v1/price/BNB", { headers }));
  const offerOf = async (gate: Awaited<ReturnType<typeof call>>) => {
    assert.equal(gate.ok, false);
    if (gate.ok) throw new Error("unreachable");
    return {
      status: gate.response.status,
      headers: gate.response.headers,
      body: (await gate.response.json()) as PaymentRequired,
    };
  };
  return { ...chain, paywall, call, offerOf, clock, store };
};

const stores: [string, () => SessionStore][] = [
  ["memory", () => new MemorySessionStore()],
  ["sqlite", () => new SqliteSessionStore(join(mkdtempSync(join(tmpdir(), "crackpay-")), "s.sqlite"))],
];

for (const [name, makeStore] of stores) {
  test(`[${name}] unpaid request gets a 402 with a complete offer`, async () => {
    const t = setup(makeStore());
    const { status, headers, body } = await t.offerOf(await t.call());
    assert.equal(status, 402);
    assert.match(headers.get("www-authenticate") ?? "", /^CrackPay /);
    assert.equal(body.error, "payment_required");
    assert.equal(body.offer.scheme, "anoma-shielded-prepaid");
    assert.equal(body.offer.resource, "/v1/price/BNB");
    assert.equal(body.offer.payTo, `pay-address-for-${body.offer.sessionId}`);
    assert.deepEqual(body.offer.packs, [
      { id: "small", calls: 3, amount: (5n * CENT).toString(), price: "0.05" },
      { id: "large", calls: 10, amount: (12n * CENT).toString(), price: "0.12" },
    ]);
  });

  test(`[${name}] pay, claim, spend the pack, then get a new offer`, async () => {
    const t = setup(makeStore());
    const { body } = await t.offerOf(await t.call());
    const sid = body.offer.sessionId;

    const pending = await t.offerOf(await t.call({ [Header.session]: sid }));
    assert.equal(pending.body.error, "payment_pending");
    assert.equal(pending.body.offer.sessionId, sid, "the same offer stays open");

    t.pay(sid, 5n * CENT);
    const first = await t.call({ [Header.session]: sid });
    assert.ok(first.ok);
    assert.equal(first.remaining, 2);
    const token = first.headers[Header.token];
    assert.ok(token);

    const second = await t.call({ authorization: `CrackPay ${token}` });
    assert.ok(second.ok);
    assert.equal(second.remaining, 1);
    assert.equal(second.headers[Header.token], undefined);
    const third = await t.call({ authorization: `CrackPay ${token}` });
    assert.ok(third.ok && third.remaining === 0);

    const exhausted = await t.offerOf(await t.call({ authorization: `CrackPay ${token}` }));
    assert.equal(exhausted.body.error, "pack_exhausted");
    assert.notEqual(exhausted.body.offer.sessionId, sid);
  });

  test(`[${name}] a session credits once, however often it is claimed`, async () => {
    const t = setup(makeStore());
    const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
    t.pay(sid, 5n * CENT);
    const claims = await Promise.all(
      Array.from({ length: 8 }, () => t.call({ [Header.session]: sid }))
    );
    assert.equal(claims.filter(c => c.ok).length, 3, "3 calls in the pack, not 3 per claim");
    assert.equal((await t.store.get(sid))?.callsRemaining, 0);
  });

  test(`[${name}] a request can use several of a pack's calls, and gets them all back if it fails`, async () => {
    const t = setup(makeStore(), { cost: (request: Request) => (request.headers.has("x-dear") ? 2 : 1) });
    const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
    t.pay(sid, 5n * CENT);
    const dear = await t.call({ [Header.session]: sid, "x-dear": "1" });
    assert.ok(dear.ok);
    assert.equal(dear.remaining, 1);
    await dear.refund();
    assert.equal((await t.store.get(sid))?.callsRemaining, 3);

    assert.ok((await t.call({ [Header.session]: sid, "x-dear": "1" })).ok);
    const short = await t.offerOf(await t.call({ [Header.session]: sid, "x-dear": "1" }));
    assert.equal(short.body.error, "pack_exhausted", "one call left does not cover a request that needs two");
    assert.equal((await t.store.get(sid))?.callsRemaining, 1, "and the one left is not taken");
    assert.ok((await t.call({ [Header.session]: sid })).ok, "it still buys a request that needs one");
  });

  test(`[${name}] a failed call can be refunded, but never past the pack size`, async () => {
    const t = setup(makeStore());
    const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
    t.pay(sid, 5n * CENT);
    const first = await t.call({ [Header.session]: sid });
    assert.ok(first.ok);
    await first.refund();
    await first.refund();
    assert.equal((await t.store.get(sid))?.callsRemaining, 3);
  });
}

test("underpayment is not credited and is reported back", async () => {
  const t = setup();
  const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
  t.pay(sid, 5n * CENT - 1n);
  const { body } = await t.offerOf(await t.call({ [Header.session]: sid }));
  assert.equal(body.error, "payment_pending");
  assert.equal(body.received, (5n * CENT - 1n).toString());
});

test("the payment picks the largest pack it covers", async () => {
  const t = setup();
  const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
  t.pay(sid, 12n * CENT);
  const gate = await t.call({ [Header.session]: sid });
  assert.ok(gate.ok && gate.remaining === 9);
  assert.equal((await t.store.get(sid))?.packId, "large");
});

test("tampered, foreign and expired tokens are refused", async () => {
  const t = setup();
  const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
  t.pay(sid, 12n * CENT);
  const gate = await t.call({ [Header.session]: sid });
  assert.ok(gate.ok);
  const token = gate.headers[Header.token]!;

  const [body, signature] = token.split(".");
  const forged = Buffer.from(
    JSON.stringify({ sid: "someone-else", aud: "test-seller", exp: 9_999_999_999 })
  ).toString("base64url");
  for (const bad of [`${forged}.${signature}`, `${body}.AAAA`, "garbage", ""]) {
    const refused = await t.offerOf(await t.call({ authorization: `CrackPay ${bad}` }));
    assert.equal(refused.body.error, "invalid_token");
  }

  const other = setup(t.store, { seller: "other-seller" });
  const foreign = await other.offerOf(await other.call({ authorization: `CrackPay ${token}` }));
  assert.equal(foreign.body.error, "invalid_token", "a token is bound to one seller");

  t.clock.now += 61 * 60_000;
  const expired = await t.offerOf(await t.call({ authorization: `CrackPay ${token}` }));
  assert.equal(expired.body.error, "invalid_token");
  const renewed = await t.call({ [Header.session]: sid });
  assert.ok(renewed.ok && renewed.headers[Header.token], "the session ID renews the token");
  assert.equal((await t.store.get(sid))?.callsRemaining, 8, "refused calls cost nothing");
});

test("offers expire, with a grace period for payments still proving", async () => {
  const t = setup();
  const late = (await t.offerOf(await t.call())).body.offer.sessionId;
  const tooLate = (await t.offerOf(await t.call())).body.offer.sessionId;

  t.clock.now += 20 * 60_000; // offer expired 10 minutes ago, inside the grace period
  t.pay(late, 5n * CENT);
  assert.ok((await t.call({ [Header.session]: late })).ok);

  t.clock.now += 10 * 60_000; // past offer expiry + grace
  t.pay(tooLate, 5n * CENT);
  const refused = await t.offerOf(await t.call({ [Header.session]: tooLate }));
  assert.equal(refused.body.error, "offer_expired");
  assert.equal((await t.store.get(tooLate))?.status, "expired", "kept, so the funds stay recoverable");
});

test("unknown sessions get a fresh offer", async () => {
  const t = setup();
  const { body } = await t.offerOf(await t.call({ [Header.session]: "nope" }));
  assert.equal(body.error, "unknown_session");
});

test("payment lookups are throttled per session", async () => {
  const t = setup(new MemorySessionStore(), { checkIntervalMs: 3_000 });
  const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
  for (let i = 0; i < 5; i++) await t.call({ [Header.session]: sid });
  assert.equal(t.lookups(), 1);
  t.clock.now += 3_000;
  await t.call({ [Header.session]: sid });
  assert.equal(t.lookups(), 2);
});

test("open offers are capped", async () => {
  const t = setup(new MemorySessionStore(), { maxOpenOffers: 2 });
  await t.call();
  await t.call();
  const capped = await t.call();
  assert.ok(!capped.ok && capped.response.status === 503);
  t.clock.now += 11 * 60_000;
  assert.equal((await t.offerOf(await t.call())).status, 402, "expired offers free the cap");
});

test("an unreachable payment network is a 503, not a pass", async () => {
  const t = setup();
  const sid = (await t.offerOf(await t.call())).body.offer.sessionId;
  t.verifier.payments = async () => {
    throw new Error("indexer down");
  };
  t.verifier.openSession = async () => {
    throw new Error("indexer down");
  };
  const attempts: Record<string, string>[] = [{}, { [Header.session]: sid }];
  for (const headers of attempts) {
    const gate = await t.call(headers);
    assert.ok(!gate.ok && gate.response.status === 503);
  }
});

test("two paywalls on one store do not honour each other's packs", async () => {
  const a = setup(undefined, { seller: "a", owns: (session: { resource: string }) => session.resource.startsWith("/v1/") });
  const b = setup(a.store, { seller: "b", owns: (session: { resource: string }) => session.resource.startsWith("/other/") });
  const sid = (await a.offerOf(await a.call())).body.offer.sessionId;
  a.pay(sid, 5n * CENT);
  const mine = await a.call({ [Header.session]: sid });
  assert.ok(mine.ok);
  const theirs = await b.offerOf(await b.call({ [Header.session]: sid }));
  assert.equal(theirs.body.error, "unknown_session");
  const byToken = await b.offerOf(await b.call({ authorization: `CrackPay ${mine.headers[Header.token]}` }));
  assert.equal(byToken.body.error, "invalid_token");
  assert.equal((await a.store.get(sid))?.callsRemaining, 2, "nothing was taken from the pack");
});
