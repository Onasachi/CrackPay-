import { randomUUID } from "node:crypto";
import {
  AUTH_SCHEME,
  Header,
  PROTOCOL_VERSION,
  SCHEME,
  type Offer,
  type Pack,
  type PaymentRequired,
  type PaymentRequiredReason,
} from "@crackpay/core";
import type { PaymentVerifier } from "@crackpay/verifier";
import { formatUnits, parseUnits } from "viem";
import type { Session, SessionStore } from "./store.ts";
import { signToken, verifyToken } from "./token.ts";

export type PackInput = {
  id: string;
  calls: number;
  /** Price in whole tokens, e.g. "0.25". Keep it well above the ~0.014 network fee. */
  price: string;
};

export type PaywallOptions = {
  /** Names this seller in offers and binds access tokens to it. */
  seller: string;
  packs: PackInput[];
  verifier: PaymentVerifier;
  store: SessionStore;
  /** Signs access tokens. Defaults to a secret derived from the verifier's seed. */
  tokenSecret?: Uint8Array;
  /** How long a buyer has to start paying an offer. Default 10 minutes. */
  offerTtlMs?: number;
  /**
   * How long after an offer expires a payment for it is still credited. Proving
   * takes time, so a payment started in the last minute lands late. Default 15 minutes.
   */
  paymentGraceMs?: number;
  /** Access token lifetime. Default 1 hour; a session claim renews it. */
  tokenTtlMs?: number;
  /** Minimum gap between payment lookups for one session. Default 3 seconds. */
  checkIntervalMs?: number;
  /** Unpaid offers allowed open at once, to bound what a flood of requests costs. */
  maxOpenOffers?: number;
  /**
   * How many of a pack's calls a request uses. Default 1. Lets one pack cover endpoints that
   * cost the seller different amounts. A pack with fewer calls left than a request needs is
   * answered as used up; the buyer's token still works on cheaper endpoints.
   */
  cost?: (request: Request) => number;
  /**
   * Whether a session in the store is this paywall's to honour. For several paywalls that share
   * one store: without it a pack bought from one could be spent at another. Default: all are.
   */
  owns?: (session: Session) => boolean;
  /** Called with failures reaching the payment network, for logging. */
  onError?: (error: unknown) => void;
  now?: () => number;
};

export type Gate =
  | {
      ok: true;
      sessionId: string;
      /** Calls left in the pack after this one. */
      remaining: number;
      /** Headers to add to the response. */
      headers: Record<string, string>;
      /** Gives the call back, for when the handler fails. */
      refund: () => Promise<void>;
    }
  | { ok: false; response: Response };

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
  });

const MESSAGES: Record<PaymentRequiredReason, string> = {
  payment_required:
    "Pay one pack's amount to offer.payTo with an AnomaPay shielded transfer, then retry with the X-CrackPay-Session header.",
  payment_pending:
    "No complete payment for this session yet. Retry with the same X-CrackPay-Session header once the transfer has completed.",
  pack_exhausted: "This pack has no calls left. Pay the new offer to continue.",
  offer_expired: "That offer expired unpaid. Pay the new offer instead.",
  unknown_session: "Unknown session. Pay the new offer instead.",
  invalid_token:
    "Access token invalid or expired. Retry with the X-CrackPay-Session header to renew it, or pay the new offer.",
};

export const createPaywall = (options: PaywallOptions) => {
  const {
    seller,
    verifier,
    store,
    offerTtlMs = 10 * 60_000,
    paymentGraceMs = 15 * 60_000,
    tokenTtlMs = 60 * 60_000,
    checkIntervalMs = 3_000,
    maxOpenOffers = 500,
    now = Date.now,
  } = options;
  if (options.packs.length === 0) throw new Error("At least one pack is required");
  const tokenSecret = options.tokenSecret ?? verifier.deriveSecret("access-token");

  let packs: Pack[] | undefined;
  const quotePacks = async () => {
    if (packs) return packs;
    const { token } = await verifier.asset();
    packs = options.packs.map(p => {
      const amount = parseUnits(p.price, token.decimals);
      if (!Number.isInteger(p.calls) || p.calls <= 0 || amount <= 0n) {
        throw new Error(`Pack "${p.id}" needs a positive call count and price`);
      }
      return {
        id: p.id,
        calls: p.calls,
        amount: amount.toString(),
        price: formatUnits(amount, token.decimals),
      };
    });
    return packs;
  };

  const toOffer = async (session: Session): Promise<Offer> => {
    const { chain, token } = await verifier.asset();
    return {
      scheme: SCHEME,
      seller,
      network: chain.network,
      chainId: chain.chainId,
      token: { symbol: token.symbol, address: token.address, decimals: token.decimals },
      payTo: session.payAddress,
      sessionId: session.id,
      expiresAt: new Date(session.expiresAt).toISOString(),
      packs: session.packs,
      resource: session.resource,
    };
  };

  const paymentRequired = async (
    reason: PaymentRequiredReason,
    session: Session,
    extra: { received?: bigint; retryAfter?: number } = {}
  ): Promise<Gate> => {
    const body: PaymentRequired = {
      crackpay: PROTOCOL_VERSION,
      error: reason,
      message: MESSAGES[reason],
      offer: await toOffer(session),
      ...(extra.received === undefined ? {} : { received: extra.received.toString() }),
    };
    return {
      ok: false,
      response: json(402, body, {
        "WWW-Authenticate": `${AUTH_SCHEME} realm="${seller}"`,
        ...(extra.retryAfter ? { "Retry-After": String(extra.retryAfter) } : {}),
      }),
    };
  };

  /** Opens a fresh session and answers 402 with its offer. */
  const newOffer = async (
    reason: PaymentRequiredReason,
    resource: string
  ): Promise<Gate> => {
    if ((await store.countOpen(now())) >= maxOpenOffers) {
      return {
        ok: false,
        response: json(
          503,
          { error: "too_many_open_offers", message: "Try again shortly." },
          { "Retry-After": "30" }
        ),
      };
    }
    const id = randomUUID();
    const { payAddress } = await verifier.openSession(id);
    const createdAt = now();
    const session: Session = {
      id,
      resource,
      payAddress,
      packs: await quotePacks(),
      createdAt,
      expiresAt: createdAt + offerTtlMs,
      status: "pending",
      packId: null,
      callsTotal: 0,
      callsRemaining: 0,
      paidAmount: null,
      transactionHashes: [],
      paidAt: null,
    };
    await store.create(session);
    return paymentRequired(reason, session);
  };

  const serve = async (
    sessionId: string,
    resource: string,
    withToken: boolean,
    cost: number
  ): Promise<Gate> => {
    const remaining = await store.consume(sessionId, cost);
    if (remaining === undefined) return newOffer("pack_exhausted", resource);
    const headers: Record<string, string> = {
      [Header.remaining]: String(remaining),
    };
    if (withToken) {
      headers[Header.token] = signToken(tokenSecret, {
        sid: sessionId,
        aud: seller,
        exp: Math.floor((now() + tokenTtlMs) / 1000),
      });
    }
    return {
      ok: true,
      sessionId,
      remaining,
      headers,
      refund: () => store.refund(sessionId, cost),
    };
  };

  /** Last payment lookup per pending session, and the amount it found. */
  const lastCheck = new Map<string, { at: number; received: bigint }>();

  const claim = async (sessionId: string, resource: string, cost: number): Promise<Gate> => {
    const session = await store.get(sessionId);
    if (!session || options.owns?.(session) === false) return newOffer("unknown_session", resource);
    if (session.status === "paid") return serve(sessionId, resource, true, cost);
    if (session.status === "expired") return newOffer("offer_expired", resource);

    if (now() > session.expiresAt + paymentGraceMs) {
      await store.expire(sessionId);
      lastCheck.delete(sessionId);
      return newOffer("offer_expired", resource);
    }

    const previous = lastCheck.get(sessionId);
    if (previous && now() - previous.at < checkIntervalMs) {
      return paymentRequired("payment_pending", session, {
        received: previous.received,
        retryAfter: Math.ceil(checkIntervalMs / 1000),
      });
    }
    const { total, payments } = await verifier.payments(sessionId);
    lastCheck.set(sessionId, { at: now(), received: total });

    // The biggest pack the payment covers. Paying for two packs buys the larger one once.
    const pack = session.packs
      .filter(p => BigInt(p.amount) <= total)
      .sort((a, b) => b.calls - a.calls)[0];
    if (!pack) {
      return paymentRequired("payment_pending", session, {
        received: total,
        retryAfter: 5,
      });
    }
    await store.credit(sessionId, {
      packId: pack.id,
      calls: pack.calls,
      paidAmount: total.toString(),
      transactionHashes: payments.map(p => p.transactionHash),
      paidAt: now(),
    });
    lastCheck.delete(sessionId);
    // If a concurrent claim credited first, this one simply draws from the same pack.
    return serve(sessionId, resource, true, cost);
  };

  const decide = async (request: Request): Promise<Gate> => {
    const resource = new URL(request.url).pathname;
    const cost = Math.max(1, Math.floor(options.cost?.(request) ?? 1));

    const authorization = request.headers
      .get("authorization")
      ?.match(new RegExp(`^${AUTH_SCHEME}(?:\\s+(.*))?$`, "i"));
    if (authorization) {
      const claims = verifyToken(tokenSecret, authorization[1] ?? "", seller, now());
      if (!claims) return newOffer("invalid_token", resource);
      return serve(claims.sid, resource, false, cost);
    }

    const sessionId = request.headers.get(Header.session)?.trim();
    if (sessionId) return claim(sessionId, resource, cost);

    return newOffer("payment_required", resource);
  };

  /**
   * Decides whether a request may proceed. Framework-neutral. If the payment
   * network cannot be reached the answer is 503, never a pass and never a
   * 402 the buyer could pay into a session that was not opened.
   */
  const gate = async (request: Request): Promise<Gate> => {
    try {
      return await decide(request);
    } catch (error) {
      // The verifier refuses to open more sessions than it can register in time. Named, not
      // imported: any verifier may signal it this way.
      if (error instanceof Error && error.name === "RegistrationBusyError") {
        return {
          ok: false,
          response: json(
            503,
            { error: "too_many_open_offers", message: "Try again shortly." },
            { "Retry-After": "5" }
          ),
        };
      }
      options.onError?.(error);
      return {
        ok: false,
        response: json(
          503,
          {
            error: "payment_backend_unavailable",
            message: "The payment network could not be reached. Try again shortly.",
          },
          { "Retry-After": "10" }
        ),
      };
    }
  };

  return {
    gate,

    /** Hono middleware: `app.use("/v1/*", paywall.hono())`. */
    hono:
      () =>
      async (
        c: { req: { raw: Request }; res: Response },
        next: () => Promise<void>
      ): Promise<Response | void> => {
        const result = await gate(c.req.raw);
        if (!result.ok) return result.response;
        await next();
        if (c.res.status >= 500) {
          await result.refund();
          return;
        }
        for (const [name, value] of Object.entries(result.headers)) {
          c.res.headers.set(name, value);
        }
      },

    /** Express middleware: `app.use("/v1", paywall.express())`. */
    express:
      () =>
      (req: ExpressRequest, res: ExpressResponse, next: (error?: unknown) => void) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(name, value);
        }
        const url = `http://${req.headers.host ?? "localhost"}${req.originalUrl ?? req.url}`;
        gate(new Request(url, { method: "GET", headers }))
          .then(async result => {
            if (!result.ok) {
              res.status(result.response.status);
              result.response.headers.forEach((value, name) => res.setHeader(name, value));
              res.end(await result.response.text());
              return;
            }
            for (const [name, value] of Object.entries(result.headers)) {
              res.setHeader(name, value);
            }
            res.on("finish", () => {
              if (res.statusCode >= 500) void result.refund();
            });
            next();
          })
          .catch(next);
      },
  };
};

export type Paywall = ReturnType<typeof createPaywall>;

/** The parts of Express's request and response this middleware touches. */
type ExpressRequest = {
  url: string;
  originalUrl?: string;
  headers: Record<string, string | string[] | undefined>;
};
type ExpressResponse = {
  statusCode: number;
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
  on(event: "finish", listener: () => void): unknown;
};
