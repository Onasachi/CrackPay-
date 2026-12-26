import type { Offer } from "@crackpay/core";

/** The purchase was refused by the operator's spending rules. Nothing was paid. */
export class SpendingRefusedError extends Error {
  constructor(
    readonly rule:
      | "seller_not_allowed"
      | "pack_price_over_cap"
      | "daily_limit_reached"
      | "unsupported_offer",
    message: string,
    readonly offer?: Offer
  ) {
    super(message);
    this.name = "SpendingRefusedError";
  }
}

/** The wallet cannot cover the pack and its fee. */
export class InsufficientFundsError extends Error {
  constructor(
    message: string,
    readonly payAddress: string
  ) {
    super(message);
    this.name = "InsufficientFundsError";
  }
}

/** A payment was sent but the seller has not credited it yet. Do not pay again. */
export class PaymentPendingError extends Error {
  constructor(
    message: string,
    readonly sessionId: string
  ) {
    super(message);
    this.name = "PaymentPendingError";
  }
}

/** The transfer itself failed. Nothing left the wallet. */
export class PaymentFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentFailedError";
  }
}
