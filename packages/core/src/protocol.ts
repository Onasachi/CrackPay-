/**
 * The CrackPay wire protocol: HTTP 402 with a prepaid, shielded scheme.
 *
 *   1. GET /resource                         -> 402 + PaymentRequired (an Offer)
 *   2. shielded transfer of a pack's amount to offer.payTo
 *   3. GET /resource  X-CrackPay-Session: id -> 200 + X-CrackPay-Token
 *   4. GET /resource  Authorization: CrackPay <token> -> 200, until the pack runs out
 */
import type { Address } from "viem";

export const PROTOCOL_VERSION = 1;
export const SCHEME = "anoma-shielded-prepaid";
export const AUTH_SCHEME = "CrackPay";

export const Header = {
  /** Request: claim a paid session. The ID is a secret between buyer and seller. */
  session: "x-crackpay-session",
  /** Response: the access token to present on later calls. */
  token: "x-crackpay-token",
  /** Response: calls left in the pack after this one. */
  remaining: "x-crackpay-calls-remaining",
} as const;

export type Pack = {
  id: string;
  calls: number;
  /** Price in the token's smallest unit, as a decimal string. */
  amount: string;
  /** Price in whole tokens, for display. */
  price: string;
};

export type Offer = {
  scheme: typeof SCHEME;
  seller: string;
  network: string;
  chainId: number;
  token: { symbol: string; address: Address; decimals: number };
  /** AnomaPay Pay Address unique to this session. Pay exactly one pack's amount. */
  payTo: string;
  sessionId: string;
  /** ISO 8601. Start the payment before this; a new offer is needed after. */
  expiresAt: string;
  packs: Pack[];
  /** The path that was requested. */
  resource: string;
};

export type PaymentRequiredReason =
  | "payment_required"
  | "payment_pending"
  | "pack_exhausted"
  | "offer_expired"
  | "unknown_session"
  | "invalid_token";

export type PaymentRequired = {
  crackpay: typeof PROTOCOL_VERSION;
  error: PaymentRequiredReason;
  message: string;
  offer: Offer;
  /** Valid payment seen so far for this session, in the smallest unit. */
  received?: string;
};
