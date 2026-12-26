import { randomUUID } from "node:crypto";
import {
  AUTH_SCHEME,
  Header,
  PROTOCOL_VERSION,
  SCHEME,
  type Offer,
  type Pack,
  type PaymentRequired,
} from "@crackpay/core";
import { formatUnits, isAddressEqual, parseUnits } from "viem";
import {
  InsufficientFundsError,
  PaymentFailedError,
  PaymentPendingError,
  SpendingRefusedError,
} from "./errors.ts";
import { Ledger, type Credential, type Purchase } from "./ledger.ts";
import { TransferRejectedError, WalletShortError, type Wallet } from "./wallet.ts";

export type SpendingCaps = {
  /** Most the agent may pay for one pack, in whole tokens. Fee not included. */
  maxPackPrice: string;
  /** Most the agent may commit in any 24 hours, price plus fees, in whole tokens. */
  dailyLimit: string;
  /**
   * Hosts the agent may buy from, e.g. ["api.example.com", "localhost:8402"].
   * Empty or absent allows any host.
   */
  allowedSellers?: string[];
};

export type ClientOptions = {
  wallet: Wallet;
  caps: SpendingCaps;
  ledger?: Ledger;
  /** The one chain and token this agent pays in. */
  network?: string;
  token?: string;
  /** How long to wait for a seller to credit a completed payment. Default 90 s. */
  claimTimeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Progress during a purchase, for logs or a UI. */
  onEvent?: (event: ClientEvent) => void;
};

export type ClientEvent =
  | { type: "offer"; offer: Offer }
  | { type: "paying"; pack: Pack; fee: string; etaSeconds?: number }
  | { type: "paid"; purchase: Purchase }
  | { type: "claiming"; sessionId: string };

export type CallOptions = {
  /** Buy this pack instead of the cheapest one. */
  pack?: string;
  /** Never pay: return the 402 as it is. */
  payment?: "auto" | "never";
};

export type Quote = {
  offer: Offer;
  /** The pack that would be bought. */
  pack: Pack;
  /** Whether the spending rules allow buying it. The fee is not known until payment. */
  allowed: boolean;
  refusal?: string;
};

const DAY_MS = 24 * 60 * 60_000;
/** An offer with less time left than this is refreshed before paying. */
const MIN_OFFER_LIFE_MS = 45_000;

const isPaymentRequired = (body: unknown): body is PaymentRequired => {
  const b = body as PaymentRequired | undefined;
  return (
    !!b &&
    b.crackpay === PROTOCOL_VERSION &&
    typeof b.error === "string" &&
    typeof b.offer?.sessionId === "string" &&
    typeof b.offer?.payTo === "string" &&
    Array.isArray(b.offer?.packs)
  );
};

export const createClient = (options: ClientOptions) => {
  const {
    wallet,
    caps,
    ledger = new Ledger(),
    network = "bsc",
    token: tokenSymbol = "USDT",
    claimTimeoutMs = 90_000,
    now = Date.now,
    sleep = ms => new Promise<void>(resolve => setTimeout(resolve, ms)),
    onEvent,
  } = options;
  const doFetch = options.fetch ?? fetch;
  const allowedSellers = (caps.allowedSellers ?? []).map(h => h.toLowerCase());

  /** One purchase at a time: two at once would try to spend the same notes. */
  let paying: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = paying.then(task, task);
    paying = run.catch(() => undefined);
    return run;
  };

  const credentialKey = (origin: string, seller: string) => `${origin}|${seller}`;

  const send = (url: URL, init: RequestInit | undefined, credential?: Credential) => {
    const headers = new Headers(init?.headers);
    headers.delete(Header.session);
    if (credential?.token) {
      headers.set("authorization", `${AUTH_SCHEME} ${credential.token}`);
    } else if (credential) {
      headers.set(Header.session, credential.sessionId);
    }
    return doFetch(url, { ...init, headers });
  };

  /** Reads a 402's offer without consuming the response the caller may get back. */
  const readOffer = async (response: Response) => {
    if (response.status !== 402) return undefined;
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => undefined);
    return isPaymentRequired(body) ? body : undefined;
  };

  /** Stores what a successful response says about the session it drew from. */
  const remember = (response: Response, credential: Credential) => {
    const token = response.headers.get(Header.token) ?? credential.token;
    const remaining = response.headers.get(Header.remaining);
    // A seller serving the session is proof its payment arrived.
    const purchase = ledger.purchaseForSession(credential.sessionId);
    if (purchase?.status === "submitting") {
      ledger.updatePurchase(purchase.id, { status: "completed", error: undefined });
    }
    ledger.setCredential(credentialKey(credential.origin, credential.seller), {
      ...credential,
      token,
      callsRemaining: remaining === null ? credential.callsRemaining : Number(remaining),
    });
  };

  /**
   * Checks an offer against the wallet's own view of the token and the
   * operator's rules, and picks the pack. An offer is untrusted input: it is
   * whatever the remote server chose to say.
   */
  const evaluate = async (url: URL, offer: Offer, wanted?: string) => {
    const refuse = (rule: SpendingRefusedError["rule"], message: string) =>
      new SpendingRefusedError(rule, message, offer);

    if (allowedSellers.length > 0 && !allowedSellers.includes(url.host.toLowerCase())) {
      throw refuse("seller_not_allowed", `${url.host} is not on the allowed sellers list`);
    }
    if (offer.scheme !== SCHEME) {
      throw refuse("unsupported_offer", `Unsupported payment scheme "${offer.scheme}"`);
    }
    if (
      offer.network !== network ||
      offer.token?.symbol?.toUpperCase() !== tokenSymbol.toUpperCase()
    ) {
      throw refuse(
        "unsupported_offer",
        `This agent pays in ${tokenSymbol} on ${network}; the offer asks for ${offer.token?.symbol} on ${offer.network}`
      );
    }
    const asset = await wallet.asset(network, tokenSymbol);
    if (
      !isAddressEqual(asset.address, offer.token.address) ||
      asset.decimals !== offer.token.decimals
    ) {
      throw refuse("unsupported_offer", "The offer's token contract is not the real one");
    }

    const priced = offer.packs.filter(
      p =>
        typeof p.id === "string" &&
        Number.isInteger(p.calls) &&
        p.calls > 0 &&
        /^[1-9]\d*$/.test(String(p.amount))
    );
    const pack = wanted
      ? priced.find(p => p.id === wanted)
      : priced.sort((a, b) => (BigInt(a.amount) < BigInt(b.amount) ? -1 : 1))[0];
    if (!pack) {
      throw refuse(
        "unsupported_offer",
        wanted ? `The offer has no pack "${wanted}"` : "The offer has no usable pack"
      );
    }

    const amount = BigInt(pack.amount);
    const price = formatUnits(amount, asset.decimals);
    if (amount > parseUnits(caps.maxPackPrice, asset.decimals)) {
      throw refuse(
        "pack_price_over_cap",
        `Pack "${pack.id}" costs ${price} ${tokenSymbol}, over the ${caps.maxPackPrice} per-pack cap`
      );
    }
    const checkDaily = (fee: bigint) => {
      const limit = parseUnits(caps.dailyLimit, asset.decimals);
      const spent = ledger.spentSince(now() - DAY_MS, network, tokenSymbol);
      if (spent + amount + fee > limit) {
        throw refuse(
          "daily_limit_reached",
          `Buying this would bring the last 24 hours to ${formatUnits(spent + amount + fee, asset.decimals)} ${tokenSymbol}, over the ${caps.dailyLimit} daily limit`
        );
      }
    };
    checkDaily(0n);
    return { pack: { ...pack, price }, amount, asset, checkDaily };
  };

  /** Retries with the session ID until the seller credits the payment. */
  const claim = async (
    url: URL,
    init: RequestInit | undefined,
    credential: Credential
  ): Promise<Response> => {
    onEvent?.({ type: "claiming", sessionId: credential.sessionId });
    const deadline = now() + claimTimeoutMs;
    for (;;) {
      const response = await send(url, init, { ...credential, token: undefined });
      const required = await readOffer(response);
      if (!required) {
        if (response.ok) remember(response, credential);
        return response;
      }
      const stillOurs =
        required.error === "payment_pending" &&
        required.offer.sessionId === credential.sessionId;
      if (!stillOurs || now() >= deadline) {
        throw new PaymentPendingError(
          stillOurs
            ? `Paid, but ${url.host} has not credited session ${credential.sessionId} after ${Math.round(claimTimeoutMs / 1000)} s. Calling again will retry the claim without paying twice.`
            : `Paid, but ${url.host} answered "${required.error}" for session ${credential.sessionId}.`,
          credential.sessionId
        );
      }
      const retryAfter = Number(response.headers.get("retry-after"));
      await sleep(Math.min(Math.max(retryAfter || 3, 1), 10) * 1000);
    }
  };

  const buy = async (
    url: URL,
    init: RequestInit | undefined,
    offer: Offer,
    call: CallOptions
  ): Promise<Response> => {
    onEvent?.({ type: "offer", offer });
    const { pack, amount, asset, checkDaily } = await evaluate(url, offer, call.pack);

    const prepared = await wallet
      .prepare({ payTo: offer.payTo, amount, network, symbol: tokenSymbol })
      .catch(async error => {
        if (!(error instanceof WalletShortError)) throw error;
        const payAddress = await wallet.payAddress();
        throw new InsufficientFundsError(
          `The wallet cannot cover ${pack.price} ${tokenSymbol} plus the fee. Top up this Pay Address: ${payAddress}`,
          payAddress
        );
      });
    checkDaily(prepared.fee);

    const credential: Credential = {
      origin: url.origin,
      seller: offer.seller,
      sessionId: offer.sessionId,
    };
    const purchase: Purchase = {
      id: randomUUID(),
      at: now(),
      origin: url.origin,
      seller: offer.seller,
      resource: offer.resource,
      sessionId: offer.sessionId,
      packId: pack.id,
      calls: pack.calls,
      network,
      token: tokenSymbol,
      decimals: asset.decimals,
      amount: amount.toString(),
      fee: prepared.fee.toString(),
      status: "submitting",
    };
    // Written before any money moves, so a crash mid-payment still leaves a
    // record that counts against the limit and a session to claim later.
    ledger.addPurchase(purchase);
    ledger.setCredential(credentialKey(url.origin, offer.seller), credential);
    onEvent?.({
      type: "paying",
      pack,
      fee: formatUnits(prepared.fee, asset.decimals),
      etaSeconds: prepared.etaSeconds,
    });

    let submitted = false;
    try {
      const result = await prepared.send(requestId => {
        submitted = true;
        ledger.updatePurchase(purchase.id, { requestId });
      });
      Object.assign(purchase, { ...result, status: "completed" });
      ledger.updatePurchase(purchase.id, {
        status: "completed",
        requestId: result.requestId,
        transactionHash: result.transactionHash ?? undefined,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!submitted || error instanceof TransferRejectedError) {
        // Never reached the network, or the network said it failed: nothing was spent.
        ledger.updatePurchase(purchase.id, { status: "failed", error: message });
        ledger.deleteCredential(credentialKey(url.origin, offer.seller));
        throw new PaymentFailedError(
          submitted
            ? `The payment network rejected the transfer, and nothing was spent: ${message}`
            : `Payment was not sent: ${message}`
        );
      }
      // Submitted and the outcome was lost. Leave it as "submitting": it keeps
      // counting, and the next call asks the network what became of it.
      ledger.updatePurchase(purchase.id, { error: message });
      throw new PaymentPendingError(
        `Payment ${purchase.requestId ?? ""} was submitted but did not confirm: ${message}`,
        offer.sessionId
      );
    }
    onEvent?.({ type: "paid", purchase });
    return claim(url, init, credential);
  };

  /**
   * Settles a purchase whose outcome was lost, by asking the network. A
   * purchase that turns out to have failed stops counting against the limit.
   */
  const reconcile = async (purchase: Purchase): Promise<Purchase["status"]> => {
    if (purchase.status !== "submitting" || !purchase.requestId) return purchase.status;
    const outcome = await wallet.outcome(purchase.requestId).catch(() => undefined);
    if (outcome?.status === "completed") {
      ledger.updatePurchase(purchase.id, {
        status: "completed",
        transactionHash: outcome.transactionHash ?? undefined,
        error: undefined,
      });
      return "completed";
    }
    if (outcome?.status === "failed") {
      ledger.updatePurchase(purchase.id, { status: "failed", error: outcome.error });
      ledger.deleteCredential(credentialKey(purchase.origin, purchase.seller));
      return "failed";
    }
    return "submitting";
  };

  /**
   * `fetch` for paid APIs. Uses a held pack when there is one; on a CrackPay
   * 402 it buys the cheapest pack the spending rules allow, then retries.
   * The request body must be replayable (a string or buffer, not a stream).
   */
  const crackFetch = async (
    input: string | URL,
    init?: RequestInit,
    call: CallOptions = {}
  ): Promise<Response> => {
    const url = new URL(input);

    let credential = ledger.credentialForOrigin(url.origin);
    let response = await send(url, init, credential);
    let required = await readOffer(response);

    if (required && credential?.token) {
      // The token may just have expired while the session still holds calls.
      const forSeller =
        ledger.credential(credentialKey(url.origin, required.offer.seller)) ?? credential;
      if (required.error === "invalid_token" || forSeller !== credential) {
        credential = { ...forSeller, token: undefined };
        response = await send(url, init, credential);
        required = await readOffer(response);
      }
    }
    if (!required) {
      if (response.ok && credential) remember(response, credential);
      return response;
    }
    if (call.payment === "never") return response;

    const firstRequired = required;
    return exclusive(async () => {
      let current = firstRequired;
      // A purchase that finished while this one queued may already cover the call.
      const fresh = ledger.credential(credentialKey(url.origin, current.offer.seller));
      if (fresh && fresh.sessionId !== credential?.sessionId) {
        const retry = await send(url, init, fresh);
        const again = await readOffer(retry);
        if (!again) {
          if (retry.ok) remember(retry, fresh);
          return retry;
        }
        current = again;
      }

      // Our own session, paid for but not credited yet: wait, never pay twice.
      const own = ledger.purchaseForSession(current.offer.sessionId);
      if (own && own.status !== "failed") {
        const settled = await reconcile(own);
        if (settled !== "failed") {
          return claim(url, init, {
            origin: url.origin,
            seller: current.offer.seller,
            sessionId: current.offer.sessionId,
          });
        }
        // That payment never happened. Start over with a fresh offer.
        const refreshed = await readOffer(await send(url, init));
        if (!refreshed) throw new Error(`${url.host} stopped offering payment`);
        current = refreshed;
      }

      let offer = current.offer;
      if (Date.parse(offer.expiresAt) - now() < MIN_OFFER_LIFE_MS) {
        const refreshed = await readOffer(await send(url, init));
        if (!refreshed) throw new Error(`${url.host} stopped offering payment`);
        offer = refreshed.offer;
      }
      return buy(url, init, offer, call);
    });
  };

  return {
    fetch: crackFetch,

    /** Reads a URL's price without paying. Undefined when it is not behind a paywall. */
    async quote(input: string | URL, call: Pick<CallOptions, "pack"> = {}): Promise<Quote | undefined> {
      const url = new URL(input);
      const response = await send(url, undefined);
      const required = await readOffer(response);
      if (!required) {
        if (response.ok) return undefined;
        throw new Error(
          `${url.host} answered ${response.status} ${response.statusText}, which is neither a price nor a result`
        );
      }
      try {
        const { pack } = await evaluate(url, required.offer, call.pack);
        return { offer: required.offer, pack, allowed: true };
      } catch (error) {
        if (!(error instanceof SpendingRefusedError)) throw error;
        const fallback = required.offer.packs[0];
        if (!fallback) throw error;
        return { offer: required.offer, pack: fallback, allowed: false, refusal: error.message };
      }
    },

    async walletStatus() {
      return {
        payAddress: await wallet.payAddress(),
        balances: await wallet.balances(),
        paysIn: { network, token: tokenSymbol },
      };
    },

    /** What was bought, from whom, for how much, and what is left to spend. */
    async report() {
      for (const purchase of ledger.purchases()) await reconcile(purchase);
      const { decimals } = await wallet.asset(network, tokenSymbol);
      const spent = ledger.spentSince(now() - DAY_MS, network, tokenSymbol);
      const limit = parseUnits(caps.dailyLimit, decimals);
      return {
        caps: {
          maxPackPrice: caps.maxPackPrice,
          dailyLimit: caps.dailyLimit,
          allowedSellers: allowedSellers.length > 0 ? allowedSellers : "any",
          token: tokenSymbol,
        },
        last24h: {
          spent: formatUnits(spent, decimals),
          remaining: formatUnits(limit > spent ? limit - spent : 0n, decimals),
        },
        purchases: ledger.purchases().map(p => ({
          at: new Date(p.at).toISOString(),
          seller: p.seller,
          origin: p.origin,
          resource: p.resource,
          pack: p.packId,
          calls: p.calls,
          price: formatUnits(BigInt(p.amount), p.decimals),
          fee: formatUnits(BigInt(p.fee), p.decimals),
          token: p.token,
          status: p.status,
          transactionHash: p.transactionHash,
          callsRemaining: ledger.credential(credentialKey(p.origin, p.seller))?.sessionId ===
            p.sessionId
            ? ledger.credential(credentialKey(p.origin, p.seller))?.callsRemaining
            : 0,
        })),
      };
    },
  };
};

export type CrackPayClient = ReturnType<typeof createClient>;
