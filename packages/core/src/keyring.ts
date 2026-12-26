import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** The passphrase that encrypts seed files, from the environment or a file. */
const passphrase = (): string | undefined => {
  const file = process.env.CRACKPAY_PASSPHRASE_FILE;
  const value = file ? readFileSync(file, "utf8").replace(/\r?\n$/, "") : process.env.CRACKPAY_PASSPHRASE;
  // An empty setting, as in a settings template, means no passphrase.
  if (!value) return undefined;
  if (value.length < 12) throw new Error("The seed passphrase must be at least 12 characters");
  return value;
};

type EncryptedSeed = {
  crackpaySeed: 1;
  kdf: "scrypt";
  n: number;
  r: number;
  p: number;
  salt: string;
  nonce: string;
  ciphertext: string;
  tag: string;
};

const SCRYPT = { n: 2 ** 17, r: 8, p: 1 };
const deriveKey = (pass: string, salt: Buffer, k: { n: number; r: number; p: number }) =>
  scryptSync(pass.normalize("NFKC"), salt, 32, { N: k.n, r: k.r, p: k.p, maxmem: 512 * 1024 * 1024 });

/** Encrypts a seed under a passphrase: scrypt for the key, AES-256-GCM for the seed. */
export const encryptSeed = (seed: Uint8Array, pass: string): string => {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(pass, salt, SCRYPT), nonce);
  const ciphertext = Buffer.concat([cipher.update(seed), cipher.final()]);
  const file: EncryptedSeed = {
    crackpaySeed: 1,
    kdf: "scrypt",
    ...SCRYPT,
    salt: salt.toString("hex"),
    nonce: nonce.toString("hex"),
    ciphertext: ciphertext.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
  };
  return JSON.stringify(file);
};

/** Throws when the passphrase is wrong or the file was altered. */
export const decryptSeed = (contents: string, pass: string): Uint8Array<ArrayBuffer> => {
  const file = JSON.parse(contents) as EncryptedSeed;
  if (file.crackpaySeed !== 1 || file.kdf !== "scrypt") throw new Error("Unknown seed file format");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(pass, Buffer.from(file.salt, "hex"), file),
    Buffer.from(file.nonce, "hex")
  );
  decipher.setAuthTag(Buffer.from(file.tag, "hex"));
  let seed: Buffer;
  try {
    seed = Buffer.concat([decipher.update(Buffer.from(file.ciphertext, "hex")), decipher.final()]);
  } catch {
    throw new Error("Wrong passphrase for this seed, or the file is damaged");
  }
  if (seed.length !== 32) throw new Error("The seed file does not hold a 32-byte seed");
  return new Uint8Array(seed);
};

const checkName = (name: string) => {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Invalid key name "${name}"`);
};

/**
 * Loads the named 32-byte seed, creating it on first use. The file is the only
 * copy of the key: whoever can read the seed can spend the keyring's funds.
 *
 * With CRACKPAY_PASSPHRASE (or CRACKPAY_PASSPHRASE_FILE) set, a new seed is
 * stored encrypted, as `<name>.seed.enc`. An encrypted seed cannot be opened
 * without the passphrase, and is always preferred to a plain one.
 */
export const loadOrCreateSeed = (
  name: string
): { seed: Uint8Array<ArrayBuffer>; created: boolean; path: string; encrypted: boolean } => {
  checkName(name);
  const plainPath = join(keyDir(), `${name}.seed`);
  const encPath = `${plainPath}.enc`;
  const pass = passphrase();

  if (existsSync(encPath)) {
    if (!pass) {
      throw new Error(
        `${encPath} is encrypted: set CRACKPAY_PASSPHRASE or CRACKPAY_PASSPHRASE_FILE to open it`
      );
    }
    return {
      seed: decryptSeed(readFileSync(encPath, "utf8"), pass),
      created: false,
      path: encPath,
      encrypted: true,
    };
  }
  if (existsSync(plainPath)) {
    const seed = fromHex(readFileSync(plainPath, "utf8").trim() as Hex);
    if (seed.length !== 32) throw new Error(`${plainPath} is not a 32-byte seed`);
    return { seed, created: false, path: plainPath, encrypted: false };
  }
  mkdirSync(keyDir(), { recursive: true, mode: 0o700 });
  const seed = generateRandomBytes(32);
  const path = pass ? encPath : plainPath;
  writeFileSync(path, pass ? encryptSeed(seed, pass) : toHex(seed), { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
  return { seed, created: true, path, encrypted: Boolean(pass) };
};

/**
 * Encrypts an existing plain seed file under the passphrase in the environment.
 * The plain file is removed only after the encrypted one has been written and
 * read back to the same seed.
 */
export const encryptStoredSeed = (name: string): { path: string } => {
  checkName(name);
  const plainPath = join(keyDir(), `${name}.seed`);
  const encPath = `${plainPath}.enc`;
  const pass = passphrase();
  if (!pass) throw new Error("Set CRACKPAY_PASSPHRASE or CRACKPAY_PASSPHRASE_FILE first");
  if (existsSync(encPath)) throw new Error(`${encPath} exists already`);
  if (!existsSync(plainPath)) throw new Error(`${plainPath} does not exist`);
  const hex = readFileSync(plainPath, "utf8").trim();
  const seed = fromHex(hex as Hex);
  if (seed.length !== 32) throw new Error(`${plainPath} is not a 32-byte seed`);
  writeFileSync(encPath, encryptSeed(seed, pass), { mode: 0o600, flag: "wx" });
  chmodSync(encPath, 0o600);
  const readBack = decryptSeed(readFileSync(encPath, "utf8"), pass);
  if (toHex(readBack) !== toHex(seed)) {
    rmSync(encPath);
    throw new Error("The encrypted seed did not read back correctly; the plain file is untouched");
  }
  rmSync(plainPath);
  return { path: encPath };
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
