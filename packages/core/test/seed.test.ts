import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { decryptSeed, encryptSeed, encryptStoredSeed, loadOrCreateSeed } from "../src/keyring.ts";

const PASS = "correct horse battery";
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "crackpay-seed-"));
  process.env.CRACKPAY_HOME = home;
  delete process.env.CRACKPAY_PASSPHRASE;
  delete process.env.CRACKPAY_PASSPHRASE_FILE;
});
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

test("without a passphrase a seed is a plain file, as before", () => {
  const first = loadOrCreateSeed("agent");
  assert.equal(first.created, true);
  assert.equal(first.encrypted, false);
  assert.equal(hex(loadOrCreateSeed("agent").seed), hex(first.seed));
});

test("with a passphrase a new seed is never written in the clear", () => {
  process.env.CRACKPAY_PASSPHRASE = PASS;
  const first = loadOrCreateSeed("treasury");
  assert.equal(first.encrypted, true);
  assert.equal(existsSync(join(home, "keys", "treasury.seed")), false);
  assert.equal(statSync(first.path).mode & 0o777, 0o600);
  assert.equal(readFileSync(first.path, "utf8").includes(hex(first.seed)), false);
  assert.equal(hex(loadOrCreateSeed("treasury").seed), hex(first.seed));
});

test("an encrypted seed does not open without the passphrase or with a wrong one", () => {
  process.env.CRACKPAY_PASSPHRASE = PASS;
  loadOrCreateSeed("treasury");
  delete process.env.CRACKPAY_PASSPHRASE;
  assert.throws(() => loadOrCreateSeed("treasury"), /is encrypted/);
  process.env.CRACKPAY_PASSPHRASE = "a different passphrase";
  assert.throws(() => loadOrCreateSeed("treasury"), /Wrong passphrase/);
  assert.equal(existsSync(join(home, "keys", "treasury.seed")), false, "no new plain seed was made");
});

test("the passphrase can come from a file", () => {
  const file = join(home, "pass");
  writeFileSync(file, `${PASS}\n`);
  process.env.CRACKPAY_PASSPHRASE_FILE = file;
  const first = loadOrCreateSeed("seller");
  delete process.env.CRACKPAY_PASSPHRASE_FILE;
  process.env.CRACKPAY_PASSPHRASE = PASS;
  assert.equal(hex(loadOrCreateSeed("seller").seed), hex(first.seed));
});

test("an empty passphrase setting means no passphrase", () => {
  process.env.CRACKPAY_PASSPHRASE = "";
  assert.equal(loadOrCreateSeed("agent").encrypted, false);
});

test("a short passphrase is refused", () => {
  process.env.CRACKPAY_PASSPHRASE = "short";
  assert.throws(() => loadOrCreateSeed("agent"), /at least 12/);
});

test("a tampered seed file is rejected", () => {
  const seed = new Uint8Array(32).fill(7);
  const file = JSON.parse(encryptSeed(seed, PASS));
  assert.equal(hex(decryptSeed(JSON.stringify(file), PASS)), hex(seed));
  file.ciphertext = file.ciphertext.replace(/^../, file.ciphertext.startsWith("00") ? "01" : "00");
  assert.throws(() => decryptSeed(JSON.stringify(file), PASS), /Wrong passphrase|damaged/);
});

test("encrypting an existing seed keeps the same wallet and removes the plain file", () => {
  const plain = loadOrCreateSeed("agent");
  assert.throws(() => encryptStoredSeed("agent"), /Set CRACKPAY_PASSPHRASE/);
  assert.equal(existsSync(plain.path), true, "untouched without a passphrase");
  process.env.CRACKPAY_PASSPHRASE = PASS;
  const { path } = encryptStoredSeed("agent");
  assert.equal(existsSync(plain.path), false);
  assert.equal(hex(loadOrCreateSeed("agent").seed), hex(plain.seed));
  assert.equal(loadOrCreateSeed("agent").path, path);
  assert.throws(() => encryptStoredSeed("agent"), /exists already/);
});
