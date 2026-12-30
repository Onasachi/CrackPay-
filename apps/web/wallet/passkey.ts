/**
 * A wallet whose key comes from a passkey. The passkey's PRF output is the wallet's seed: it is
 * produced on the user's device after their fingerprint, face or PIN, and exists only in this
 * page's memory. No server sees it, CrackPay's included, and nothing is stored.
 *
 * A passkey belongs to the site it was made on, so this is a wallet of its own: it cannot open a
 * wallet made at anomapay.app, and it is lost if the passkey is deleted.
 */
import { createUserKeyringFromPasskey, type UserKeyring } from "@anomaorg/anoma-app-sdk";

/** Changing either value would derive a different wallet from the same passkey. Never change them. */
const PRF_INPUT = new TextEncoder().encode("crackpay:wallet:v1");
const KEYRING_SALT = "crackpay:wallet:v1";

export class PasskeyError extends Error {}

const random = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes));
const rpId = () => location.hostname;

export const passkeysAvailable = () =>
  typeof window.PublicKeyCredential === "function" && !!navigator.credentials;

const cancelled = (error: unknown) =>
  error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError");

/** Asks for an existing passkey and derives the wallet from it. */
export const unlockWallet = async (): Promise<UserKeyring> => {
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        // Nothing is being signed in to: the passkey is used only for its PRF output.
        challenge: random(32),
        rpId: rpId(),
        userVerification: "required",
        extensions: { prf: { eval: { first: PRF_INPUT } } },
      },
    })) as PublicKeyCredential | null;
  } catch (error) {
    if (cancelled(error)) throw new PasskeyError("No passkey was used. If you have not made a wallet here yet, create one.");
    throw error;
  }
  if (!credential) throw new PasskeyError("No passkey was used.");
  if (!credential.getClientExtensionResults().prf?.results?.first) {
    throw new PasskeyError(
      "This passkey cannot derive a wallet key (its provider does not support the PRF extension). Try a passkey kept in iCloud Keychain, Google Password Manager or a recent security key."
    );
  }
  return createUserKeyringFromPasskey(credential, KEYRING_SALT);
};

/** Makes a new passkey, and so a new, empty wallet. */
export const createWallet = async (): Promise<UserKeyring> => {
  const label = `CrackPay wallet (${new Date().toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })})`;
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        challenge: random(32),
        rp: { id: rpId(), name: "CrackPay" },
        user: { id: random(16), name: label, displayName: label },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        extensions: { prf: {} },
      },
    })) as PublicKeyCredential | null;
  } catch (error) {
    if (cancelled(error)) throw new PasskeyError("No passkey was created.");
    throw error;
  }
  if (!credential) throw new PasskeyError("No passkey was created.");
  if (credential.getClientExtensionResults().prf?.enabled === false) {
    throw new PasskeyError(
      "A passkey was created, but its provider cannot derive a wallet key, so it cannot be used as a wallet. You can delete it from your passkey manager."
    );
  }
  // Providers differ on whether creation returns the PRF output, so it is always read by a sign-in.
  return unlockWallet();
};
