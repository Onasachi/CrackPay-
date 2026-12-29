import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { initAnoma, ResponseError, type IndexerClient } from "@crackpay/core";
import { createVerifier, RegistrationBusyError } from "../src/index.ts";

await initAnoma();
const seed = () => new Uint8Array(randomBytes(32));

/** An indexer that records each key it is given, and can be told to refuse or to stall. */
const fakeIndexer = (behaviour: (call: number) => Promise<void> | void = () => {}) => {
  const keys: string[] = [];
  let calls = 0;
  const indexer = {
    async addKeys({ public_key }: { public_key: string }) {
      await behaviour(++calls);
      keys.push(public_key);
    },
  } as unknown as IndexerClient;
  return { indexer, keys, calls: () => calls };
};
const tooMany = () => new ResponseError("POST /add_key failed: 429 Too Many Requests", 429, null);
const fast = { intervalMs: 1 };

test("opening a session does not wait for the indexer", async () => {
  let release = () => {};
  const stalled = new Promise<void>(resolve => (release = resolve));
  const { indexer, keys } = fakeIndexer(() => stalled);
  const verifier = createVerifier({ masterSeed: seed(), indexer, registration: fast });

  const { payAddress } = await verifier.openSession("a");
  assert.ok(payAddress.length > 100);
  assert.equal(keys.length, 0, "the indexer has not answered yet");

  release();
  await verifier.registrationsIdle();
  assert.equal(keys.length, 1);
});

test("a burst of sessions is registered one at a time, in order", async () => {
  let active = 0;
  let mostAtOnce = 0;
  const { indexer, keys } = fakeIndexer(async () => {
    mostAtOnce = Math.max(mostAtOnce, ++active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
  });
  const masterSeed = seed();
  const verifier = createVerifier({ masterSeed, indexer, registration: fast });
  for (const id of ["a", "b", "c", "d", "e"]) await verifier.openSession(id);
  await verifier.registrationsIdle();

  assert.equal(mostAtOnce, 1);
  assert.equal(keys.length, 5);
  assert.equal(new Set(keys).size, 5, "each session has its own key");

  // Same seed, same ids, one at a time: the order of registration is the order of opening.
  const again = fakeIndexer();
  const second = createVerifier({ masterSeed, indexer: again.indexer, registration: fast });
  for (const id of ["a", "b", "c", "d", "e"]) {
    await second.openSession(id);
    await second.registrationsIdle();
  }
  assert.deepEqual(keys, again.keys);
});

test("a refused registration is retried until the indexer accepts it", async () => {
  const { indexer, keys, calls } = fakeIndexer(call => {
    if (call <= 3) throw tooMany();
  });
  const errors: unknown[] = [];
  const verifier = createVerifier({
    masterSeed: seed(),
    indexer,
    registration: { ...fast, onError: error => errors.push(error) },
  });
  await verifier.openSession("a");
  await verifier.registrationsIdle();

  assert.equal(calls(), 4);
  assert.equal(keys.length, 1);
  assert.equal(errors.length, 0);
});

test("a key the indexer keeps refusing is given up on, and the next one still goes", async () => {
  const { indexer, keys } = fakeIndexer(call => {
    if (call <= 2) throw tooMany();
  });
  const gaveUp: string[] = [];
  const verifier = createVerifier({
    masterSeed: seed(),
    indexer,
    registration: { ...fast, maxAttempts: 2, onError: (_error, id) => gaveUp.push(id) },
  });
  await verifier.openSession("refused");
  await verifier.openSession("fine");
  await verifier.registrationsIdle();

  assert.deepEqual(gaveUp, ["refused"]);
  assert.equal(keys.length, 1);
});

test("past the limit a session is refused, not opened and left unregistered", async () => {
  let release = () => {};
  const stalled = new Promise<void>(resolve => (release = resolve));
  const { indexer, keys } = fakeIndexer(() => stalled);
  const verifier = createVerifier({
    masterSeed: seed(),
    indexer,
    registration: { ...fast, maxPending: 3 },
  });
  for (const id of ["a", "b", "c"]) await verifier.openSession(id);
  await assert.rejects(verifier.openSession("d"), RegistrationBusyError);

  release();
  await verifier.registrationsIdle();
  assert.equal(keys.length, 3);
  // With the queue empty again, sessions open as before.
  await verifier.openSession("e");
  await verifier.registrationsIdle();
  assert.equal(keys.length, 4);
});
