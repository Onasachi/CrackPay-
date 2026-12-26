#!/usr/bin/env -S npx tsx
/**
 * CrackPay MCP server (stdio). Configure it in the MCP client's server entry,
 * through environment variables. The spending caps live here, outside the
 * model's reach: nothing an agent reads or is told can raise them.
 *
 *   CRACKPAY_AGENT            key name, default "agent"
 *   CRACKPAY_MAX_PACK_PRICE   most to pay for one pack, default 0.25
 *   CRACKPAY_DAILY_LIMIT      most to commit per 24 h, fees included, default 1
 *   CRACKPAY_ALLOWED_SELLERS  comma-separated hosts; empty allows any
 *   CRACKPAY_HOME             where keys and the purchase log live
 */
import { dirname, join } from "node:path";
import {
  anomaWallet,
  createClient,
  Ledger,
  type ClientEvent,
} from "@crackpay/client";
import { initAnoma, keyDir, keyringFromSeed, loadOrCreateSeed } from "@crackpay/core";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseUnits } from "viem";
import { createMcpServer } from "./server.ts";

const env = process.env;
const agent = env.CRACKPAY_AGENT ?? "agent";
const caps = {
  maxPackPrice: env.CRACKPAY_MAX_PACK_PRICE ?? "0.25",
  dailyLimit: env.CRACKPAY_DAILY_LIMIT ?? "1",
  allowedSellers: (env.CRACKPAY_ALLOWED_SELLERS ?? "")
    .split(",")
    .map(host => host.trim())
    .filter(Boolean),
};
// Fail at startup, not at the first purchase, on a mistyped cap.
parseUnits(caps.maxPackPrice, 18);
parseUnits(caps.dailyLimit, 18);

await initAnoma();
const { seed } = loadOrCreateSeed(agent);
const listeners = new Set<(event: ClientEvent) => void>();

const client = createClient({
  wallet: anomaWallet(keyringFromSeed(seed)),
  caps,
  ledger: new Ledger(join(dirname(keyDir()), "agents", agent, "ledger.json")),
  onEvent: event => listeners.forEach(listener => listener(event)),
});

const server = createMcpServer(client, listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
});
await server.connect(new StdioServerTransport());
// stdout is the protocol channel; anything for humans goes to stderr.
console.error(
  `crackpay-mcp ready: agent "${agent}", max ${caps.maxPackPrice}/pack, ${caps.dailyLimit}/day, sellers: ${caps.allowedSellers.join(", ") || "any"}`
);
