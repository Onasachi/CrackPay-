import type { SweepShare, Verifier } from "@crackpay/verifier";
import type { Session, SessionStore } from "./store.ts";

export type SweepEvent =
  | { type: "swept"; sessionId: string; net: bigint; fee: bigint; shared?: bigint; transactionHash: string | null }
  | { type: "skipped"; sessionId: string; balance: bigint; fee: bigint }
  | { type: "error"; sessionId: string; error: unknown };

export type SweeperOptions = {
  verifier: Pick<Verifier, "sweep">;
  store: SessionStore;
  /** How often to look for paid sessions to sweep. Default one minute. */
  intervalMs?: number;
  /**
   * Leave a payment where it is when the network fee would take more than this
   * share of it. Default 10. Such a payment stays guarded by the server's seed.
   */
  maxFeePercent?: number;
  /**
   * For a seller that takes some payments on someone else's behalf: the part of a session's
   * payment that is theirs and where it goes. It is sent whole, in the same transfer; the
   * network fee comes out of what the treasury keeps.
   */
  shareOf?: (session: Session) => SweepShare | undefined | Promise<SweepShare | undefined>;
  /** Sweep only these sessions. Default: all. */
  only?: (session: Session) => boolean;
  onEvent?: (event: SweepEvent) => void;
  now?: () => number;
};

/**
 * Moves each paid session's payment to the treasury soon after it arrives, so
 * that the server's seed guards as little as possible. With a cold treasury,
 * what a break-in can take is bounded by about one interval of revenue, plus
 * the payments too small to be worth sweeping.
 */
export const createSweeper = (options: SweeperOptions) => {
  const {
    verifier,
    store,
    intervalMs = 60_000,
    maxFeePercent = 10,
    onEvent,
    now = Date.now,
  } = options;
  const maxFee = BigInt(Math.round(maxFeePercent * 100));
  /** Sessions priced as not worth sweeping: not priced again until a restart. */
  const uneconomic = new Set<string>();
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const sweepOne = async (session: Session) => {
    const sessionId = session.id;
    const share = await options.shareOf?.(session);
    const quote = await verifier.sweep(sessionId, { send: false, share });
    if (quote.status === "empty") {
      // Already moved, by an earlier run or by hand.
      await store.markSwept(sessionId, now(), null);
      return;
    }
    // With a share, what matters is that the treasury's part covers the fee, which a quote means.
    const worthIt =
      quote.status === "quoted" && (share !== undefined || quote.fee * 10_000n <= quote.balance * maxFee);
    if (!worthIt) {
      uneconomic.add(sessionId);
      onEvent?.({ type: "skipped", sessionId, balance: quote.balance, fee: quote.fee });
      return;
    }
    const result = await verifier.sweep(sessionId, { send: true, share });
    await store.markSwept(sessionId, now(), result.transactionHash ?? null);
    onEvent?.({
      type: "swept",
      sessionId,
      net: result.net,
      fee: result.fee,
      ...(share ? { shared: share.amount } : {}),
      transactionHash: result.transactionHash ?? null,
    });
  };

  /** One pass over the unswept paid sessions. Passes never overlap. */
  const runOnce = (): Promise<void> => {
    running ??= (async () => {
      try {
        const due = (await store.list()).filter(
          s => s.status === "paid" && !s.sweptAt && !uneconomic.has(s.id) && (options.only?.(s) ?? true)
        );
        for (const session of due) {
          // One at a time, and a failure only delays that session to the next pass.
          // A transfer whose outcome was lost cannot be paid twice: a second
          // attempt spends the same notes, and the network refuses it.
          await sweepOne(session).catch(error =>
            onEvent?.({ type: "error", sessionId: session.id, error })
          );
        }
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  return {
    runOnce,
    start() {
      timer ??= setInterval(() => void runOnce().catch(() => {}), intervalMs);
      timer.unref?.();
      void runOnce().catch(() => {});
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
};
