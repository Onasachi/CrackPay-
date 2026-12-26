/**
 * Encrypts an existing seed file under a passphrase.
 *
 *   read -s CRACKPAY_PASSPHRASE && export CRACKPAY_PASSPHRASE     # typed, not shown, not in history
 *   pnpm spike:encrypt-seed treasury
 *
 * Afterwards every command that opens this seed needs the same passphrase.
 * There is no recovery: a lost passphrase loses the wallet.
 */
import { encryptStoredSeed } from "@crackpay/core";

const name = process.argv[2];
if (!name) {
  console.error("usage: encrypt-seed <keyring name>");
  process.exit(1);
}
const { path } = encryptStoredSeed(name);
console.log(`encrypted: ${path}`);
console.log("the plain seed file was removed after the encrypted one read back correctly");
