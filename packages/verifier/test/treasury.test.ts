import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { getPayAddressFromKeyring } from "@anomaorg/anoma-app-sdk";
import { initAnoma, keyringFromSeed } from "@crackpay/core";
import { createVerifier } from "../src/index.ts";

await initAnoma();
const seed = () => new Uint8Array(randomBytes(32));
const coldAddress = getPayAddressFromKeyring(keyringFromSeed(seed()));

test("a cold treasury is reported as cold, with no balance", async () => {
  const verifier = createVerifier({ masterSeed: seed(), treasuryPayAddress: coldAddress });
  assert.deepEqual(await verifier.treasury(), {
    custody: "cold",
    payAddress: coldAddress,
    balance: null,
  });
});

test("a server with a cold treasury cannot pay out", async () => {
  const verifier = createVerifier({ masterSeed: seed(), treasuryPayAddress: coldAddress });
  await assert.rejects(
    verifier.payout({ to: "0x000000000000000000000000000000000000dEaD", amount: 1n, send: false }),
    /cold/
  );
});

test("a mistyped treasury address stops the seller from starting", () => {
  for (const bad of ["", "not-an-address", coldAddress.slice(0, -1), `${coldAddress}x`]) {
    assert.throws(
      () => createVerifier({ masterSeed: seed(), treasuryPayAddress: bad }),
      /not a valid Pay Address/,
      JSON.stringify(bad)
    );
  }
});
