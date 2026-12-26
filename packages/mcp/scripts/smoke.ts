/**
 * Drives the real MCP server over stdio, the way an MCP client would.
 *
 *   tsx scripts/smoke.ts <url>          read-only tools
 *   tsx scripts/smoke.ts <url> --pay [--calls N]   also pay_and_call N times, default 2 (spends real funds)
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const url = process.argv[2] ?? "http://localhost:8402/v1/price/BNB";
const pay = process.argv.includes("--pay");
const main = join(dirname(fileURLToPath(import.meta.url)), "../src/main.ts");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["--no-warnings", "--no-deprecation", "--import", "tsx", main],
  env: { ...process.env } as Record<string, string>,
  stderr: "inherit",
});
const client = new Client({ name: "crackpay-smoke", version: "0" });
await client.connect(transport);

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const started = performance.now();
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
  const text = (result.content as { text: string }[])[0]!.text;
  console.log(
    `\n## ${name} ${JSON.stringify(args)}  ${result.isError ? "ERROR " : ""}(${((performance.now() - started) / 1000).toFixed(1)} s)`
  );
  console.log(text.replace(/"(payAddress|topUpPayAddress)": "(.{16})[^"]*"/, '"$1": "$2…"'));
  return result;
};

console.log("tools:", (await client.listTools()).tools.map(t => t.name).join(", "));
await call("wallet_status");
await call("quote", { url });
if (pay) {
  const callsArg = process.argv.indexOf("--calls");
  const calls = callsArg > 0 ? Number(process.argv[callsArg + 1]) : 2;
  const symbols = ["BNB", "ETH", "BTC", "SOL"];
  for (let i = 0; i < calls; i++) {
    await call("pay_and_call", { url: url.replace(/[^/]+$/, symbols[i % symbols.length]!) });
  }
}
await call("spending_report");
await client.close();
