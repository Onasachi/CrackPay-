/**
 * Collects the demo seller's session payments into its treasury: the cold
 * wallet named by TREASURY_PAY_ADDRESS, or else the seller's own keyring.
 *
 *   pnpm demo:sweep                  price every sweep, send nothing
 *   pnpm demo:sweep --send           sweep the sessions worth sweeping
 *   pnpm demo:sweep --max-fee 30     accept a fee up to 30% of a session (default 10)
 *
 * The network fee is flat, about 0.014 USDT per sweep, so a small session is
 * left where it is: its funds stay recoverable from the seed at any time.
 */
import { dirname, join } from "node:path";
import { keyDir, loadOrCreateSeed } from "@crackpay/core";
import { SqliteSessionStore } from "@crackpay/server";
import { createVerifier } from "@crackpay/verifier";
import { formatUnits } from "viem";

const send = process.argv.includes("--send");
const maxFeeArg = process.argv.indexOf("--max-fee");
const maxFeePercent = BigInt(maxFeeArg > 0 ? process.argv[maxFeeArg + 1]! : "10");
const verifier = createVerifier({
  masterSeed: loadOrCreateSeed("seller").seed,
  // Set to keep swept revenue in a wallet whose seed is not on this server.
  treasuryPayAddress: process.env.TREASURY_PAY_ADDRESS || undefined,
});
const store = new SqliteSessionStore(join(dirname(keyDir()), "demo-api.sqlite"));
const { token } = await verifier.asset();
const show = (amount: bigint) => formatUnits(amount, token.decimals);

// Expired sessions are checked too: a payment can land after its offer lapsed.
// Sessions for owners' listings are left to the server: it sends each owner their part.
const sessions = (await store.list()).filter(s => s.status !== "pending" && !s.resource.startsWith("/v1/apis/"));
console.log(`${sessions.length} sessions to check (${send ? "SENDING" : "dry run"})\n`);

let collected = 0n;
let fees = 0n;
let skipped = 0n;
for (const session of sessions) {
  let result = await verifier.sweep(session.id, { send: false });
  if (result.status === "empty") {
    // Nothing left in a paid session: it was swept earlier. Record it for the seller view.
    if (session.status === "paid" && !session.sweptAt) await store.markSwept(session.id, Date.now(), null);
    continue;
  }
  const worthIt =
    result.status === "quoted" && result.fee * 100n <= result.balance * maxFeePercent;
  if (!worthIt) skipped += result.balance;
  if (worthIt && send) {
    result = await verifier.sweep(session.id, { send: true });
    await store.markSwept(session.id, Date.now(), result.transactionHash ?? null);
  }
  const feeShare = result.balance > 0n ? Number((result.fee * 1000n) / result.balance) / 10 : 0;
  console.log(
    `${session.id.slice(0, 8)}  holds ${show(result.balance)}  fee ${show(result.fee)} (${feeShare}%)  net ${show(result.net)}  ${worthIt ? result.status : `left in place, fee over ${maxFeePercent}%`}${result.transactionHash ? `  ${result.transactionHash}` : ""}`
  );
  if (worthIt) {
    collected += result.net;
    fees += result.fee;
  }
}
const treasury = await verifier.treasury();
console.log(
  `\n${send ? "collected" : "would collect"} ${show(collected)} ${token.symbol}, fees ${show(fees)}`
);
if (skipped > 0n) console.log(`left in sessions: ${show(skipped)} ${token.symbol}`);
console.log(
  treasury.custody === "cold"
    ? `cold treasury ${treasury.payAddress.slice(0, 12)}…: its balance is only visible from the wallet that holds its seed`
    : `treasury holds ${show(treasury.balance)} ${token.symbol} (hot: its seed is on this machine)`
);
