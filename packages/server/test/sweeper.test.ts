import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { SweepResult } from "@crackpay/verifier";
import { createSweeper, MemorySessionStore, SqliteSessionStore, type SessionStore, type SweepEvent } from "../src/index.ts";

const FEE = 14n;
const paidSession = async (store: SessionStore, id: string, status: "paid" | "pending" = "paid") => {
  await store.create({
    id, resource: "/v1/x", payAddress: `addr-${id}`, packs: [], createdAt: 1, expiresAt: 10 ** 15,
    status: "pending", packId: null, callsTotal: 0, callsRemaining: 0, paidAmount: null,
    transactionHashes: [], paidAt: null,
  });
  if (status === "paid") {
    await store.credit(id, { packId: "starter", calls: 5, paidAmount: "250", transactionHashes: ["0x1"], paidAt: 2 });
  }
};

/** A fake chain: balances per session, and a record of what was sent. */
const fakeVerifier = (balances: Record<string, bigint>) => {
  const sent: string[] = [];
  const quoted: string[] = [];
  let failNext = false;
  return {
    sent, quoted,
    failNextSend: () => { failNext = true; },
    async sweep(sessionId: string, { send }: { send: boolean }): Promise<SweepResult> {
      const balance = balances[sessionId] ?? 0n;
      if (balance === 0n) return { sessionId, balance, fee: 0n, net: 0n, status: "empty" };
      if (balance <= FEE) return { sessionId, balance, fee: balance, net: 0n, status: "uneconomic" };
      const quote = { sessionId, balance, fee: FEE, net: balance - FEE };
      if (!send) { quoted.push(sessionId); return { ...quote, status: "quoted" }; }
      if (failNext) { failNext = false; throw new Error("network down"); }
      sent.push(sessionId);
      balances[sessionId] = 0n;
      return { ...quote, status: "swept", transactionHash: `0xsweep-${sessionId}` };
    },
  };
};

test("sweeps paid sessions once, and leaves unpaid and small ones alone", async () => {
  const store = new MemorySessionStore();
  await paidSession(store, "big");
  await paidSession(store, "small");
  await paidSession(store, "unpaid", "pending");
  const verifier = fakeVerifier({ big: 250n, small: 50n, unpaid: 0n });
  const events: SweepEvent[] = [];
  const sweeper = createSweeper({ verifier, store, onEvent: e => events.push(e), now: () => 99 });

  await sweeper.runOnce();
  assert.deepEqual(verifier.sent, ["big"], "14 of 250 is under 10%; 14 of 50 is not");
  assert.deepEqual(events.map(e => `${e.type}:${e.sessionId}`).sort(), ["skipped:small", "swept:big"]);
  const big = await store.get("big");
  assert.equal(big?.sweptAt, 99);
  assert.equal(big?.sweepTransactionHash, "0xsweep-big");
  assert.equal((await store.get("small"))?.sweptAt ?? null, null);

  await sweeper.runOnce();
  assert.deepEqual(verifier.sent, ["big"], "never swept twice");
  assert.equal(verifier.quoted.filter(id => id === "small").length, 1, "a small session is not priced again");
});

test("a failed sweep is retried on the next pass", async () => {
  const store = new MemorySessionStore();
  await paidSession(store, "a");
  const verifier = fakeVerifier({ a: 250n });
  const events: SweepEvent[] = [];
  const sweeper = createSweeper({ verifier, store, onEvent: e => events.push(e) });
  verifier.failNextSend();
  await sweeper.runOnce();
  assert.equal(events[0]?.type, "error");
  assert.equal((await store.get("a"))?.sweptAt ?? null, null);
  await sweeper.runOnce();
  assert.deepEqual(verifier.sent, ["a"]);
});

test("a session already emptied by hand is marked and not looked at again", async () => {
  const store = new MemorySessionStore();
  await paidSession(store, "a");
  const verifier = fakeVerifier({ a: 0n });
  const sweeper = createSweeper({ verifier, store });
  await sweeper.runOnce();
  assert.ok((await store.get("a"))?.sweptAt);
  assert.deepEqual(verifier.sent, []);
});

test("the fee threshold is configurable", async () => {
  const store = new MemorySessionStore();
  await paidSession(store, "small");
  const verifier = fakeVerifier({ small: 50n });
  await createSweeper({ verifier, store, maxFeePercent: 30 }).runOnce();
  assert.deepEqual(verifier.sent, ["small"], "14 of 50 is 28%");
});

test("overlapping passes do not send twice", async () => {
  const store = new MemorySessionStore();
  await paidSession(store, "a");
  const verifier = fakeVerifier({ a: 250n });
  const sweeper = createSweeper({ verifier, store });
  await Promise.all([sweeper.runOnce(), sweeper.runOnce(), sweeper.runOnce()]);
  assert.deepEqual(verifier.sent, ["a"]);
});

test("an older database file gains the sweep columns and keeps its sessions", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "crackpay-db-")), "old.sqlite");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, resource TEXT NOT NULL, pay_address TEXT NOT NULL, packs TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'expired')),
    pack_id TEXT, calls_total INTEGER NOT NULL DEFAULT 0,
    calls_remaining INTEGER NOT NULL DEFAULT 0 CHECK (calls_remaining >= 0),
    paid_amount TEXT, transaction_hashes TEXT NOT NULL DEFAULT '[]', paid_at INTEGER);
    INSERT INTO sessions (id, resource, pay_address, packs, created_at, expires_at, status, calls_total, calls_remaining, paid_amount)
    VALUES ('old', '/v1/x', 'addr', '[]', 1, 2, 'paid', 10, 4, '50');`);
  old.close();

  const store = new SqliteSessionStore(path);
  const before = await store.get("old");
  assert.equal(before?.callsRemaining, 4);
  assert.equal(before?.sweptAt, null);
  await store.markSwept("old", 123, "0xabc");
  const reopened = await new SqliteSessionStore(path).get("old");
  assert.equal(reopened?.sweptAt, 123);
  assert.equal(reopened?.sweepTransactionHash, "0xabc");
});

test("a session taken on someone else's behalf is swept with their share, and only chosen sessions are swept", async () => {
  const store = new MemorySessionStore();
  await paidSession(store, "theirs");
  await paidSession(store, "ours");
  await paidSession(store, "tight");
  const shares: Record<string, unknown> = {};
  const verifier = {
    async sweep(sessionId: string, { send, share }: { send: boolean; share?: { payAddress: string; amount: bigint } }): Promise<SweepResult> {
      const balance = { theirs: 350n, ours: 250n, tight: 260n }[sessionId] ?? 0n;
      // As the real one does: no quote unless the payment covers the share and the fee.
      if (balance - (share?.amount ?? 0n) <= FEE) return { sessionId, balance, fee: balance, net: 0n, status: "uneconomic" };
      if (send) shares[sessionId] = share;
      return { sessionId, balance, fee: FEE, net: balance - (share?.amount ?? 0n) - FEE, status: send ? "swept" : "quoted", transactionHash: "0xt" };
    },
  };
  const events: SweepEvent[] = [];
  await createSweeper({
    verifier,
    store,
    maxFeePercent: 1,
    only: session => session.id !== "ours",
    shareOf: session => ({ payAddress: `owner-of-${session.id}`, amount: 250n }),
    onEvent: e => events.push(e),
  }).runOnce();

  assert.deepEqual(shares, { theirs: { payAddress: "owner-of-theirs", amount: 250n } });
  const swept = events.find(e => e.type === "swept");
  assert.ok(swept?.type === "swept" && swept.shared === 250n && swept.net === 86n);
  assert.deepEqual(events.filter(e => e.type === "skipped").map(e => e.sessionId), ["tight"], "10 left after the share does not cover the fee");
  assert.equal((await store.get("ours"))?.sweptAt ?? null, null, "not chosen, so not touched");
});
