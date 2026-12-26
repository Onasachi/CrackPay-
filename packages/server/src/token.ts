import { createHmac, timingSafeEqual } from "node:crypto";

export type TokenClaims = {
  /** Session ID. */
  sid: string;
  /** The seller the token is good for. */
  aud: string;
  /** Expiry, in seconds since the epoch. */
  exp: number;
};

const sign = (secret: Uint8Array, body: string) =>
  createHmac("sha256", secret).update(body).digest("base64url");

/**
 * An access token is `base64url(claims).hmac`. It names a session and nothing
 * else: the call count lives in the seller's store, so a copied or replayed
 * token cannot mint calls.
 */
export const signToken = (secret: Uint8Array, claims: TokenClaims): string => {
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(secret, body)}`;
};

export const verifyToken = (
  secret: Uint8Array,
  token: string,
  audience: string,
  nowMs: number
): TokenClaims | undefined => {
  const [body, signature, ...rest] = token.split(".");
  if (!body || !signature || rest.length > 0) return undefined;
  const expected = Buffer.from(sign(secret, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return undefined;
  }
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString()) as TokenClaims;
    if (typeof claims.sid !== "string" || claims.aud !== audience) return undefined;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs) return undefined;
    return claims;
  } catch {
    return undefined;
  }
};
