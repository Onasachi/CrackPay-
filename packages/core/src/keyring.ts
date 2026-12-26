import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createUserKeyring,
  createUserKeyringFromIkm,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import {
  fromHex,
  generateRandomBytes,
  toHex,
} from "@anomaorg/anoma-app-sdk/primitives";
import type { Hex } from "viem";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Where local seeds live. Gitignored; override with CRACKPAY_HOME. */
export const keyDir = () =>
  join(process.env.CRACKPAY_HOME ?? join(repoRoot, ".crackpay"), "keys");

/**
 * Loads the named 32-byte seed, creating it on first use. The file is the only
 * copy of the key: whoever reads it can spend the keyring's shielded funds.
 */
export const loadOrCreateSeed = (
  name: string
): { seed: Uint8Array<ArrayBuffer>; created: boolean; path: string } => {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Invalid key name "${name}"`);
  const path = join(keyDir(), `${name}.seed`);
  if (existsSync(path)) {
    const seed = fromHex(readFileSync(path, "utf8").trim() as Hex);
    if (seed.length !== 32) throw new Error(`${path} is not a 32-byte seed`);
    return { seed, created: false, path };
  }
  mkdirSync(keyDir(), { recursive: true, mode: 0o700 });
  const seed = generateRandomBytes(32);
  writeFileSync(path, toHex(seed), { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
  return { seed, created: true, path };
};

/** An agent's or a seller's main keyring. */
export const keyringFromSeed = (seed: Uint8Array<ArrayBuffer>): UserKeyring =>
  createUserKeyring(seed);

/**
 * A seller's receiving keyring for one payment session, derived from the
 * master seed. A payment arriving at its Pay Address can only belong to that
 * session, which is how payments are matched without a memo field.
 */
export const sessionKeyring = (
  masterSeed: Uint8Array<ArrayBuffer>,
  sessionId: string
): UserKeyring =>
  createUserKeyringFromIkm(masterSeed, `crackpay:session:${sessionId}`);
