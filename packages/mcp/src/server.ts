import {
  InsufficientFundsError,
  PaymentFailedError,
  PaymentPendingError,
  SpendingRefusedError,
  type ClientEvent,
  type CrackPayClient,
} from "@crackpay/client";
import { Header } from "@crackpay/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { formatUnits } from "viem";
import { z } from "zod";

/** Response bodies longer than this are cut before they reach the model. */
const MAX_BODY_CHARS = 50_000;
/** Headers the agent may not set: they carry the payment credentials. */
const RESERVED_HEADERS = new Set(["authorization", Header.session, "host", "cookie"]);

const text = (value: unknown, isError = false) => ({
  content: [
    {
      type: "text" as const,
      text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
    },
  ],
  ...(isError ? { isError: true } : {}),
});

/** Turns a refusal or payment problem into something an agent can act on. */
const explain = (error: unknown) => {
  if (error instanceof SpendingRefusedError) {
    return text(
      {
        refused: error.rule,
        reason: error.message,
        note: "The operator's spending rules blocked this purchase. Nothing was paid. These rules are set outside the conversation and cannot be changed by a tool call.",
      },
      true
    );
  }
  if (error instanceof InsufficientFundsError) {
    return text(
      {
        error: "insufficient_funds",
        reason: error.message,
        topUpPayAddress: error.payAddress,
        note: "Ask the operator to send shielded funds to this Pay Address from anomapay.app.",
      },
      true
    );
  }
  if (error instanceof PaymentPendingError) {
    return text(
      {
        error: "payment_pending",
        reason: error.message,
        note: "Call pay_and_call again for the same URL to retry. It will not pay twice.",
      },
      true
    );
  }
  if (error instanceof PaymentFailedError) {
    return text({ error: "payment_failed", reason: error.message }, true);
  }
  return text(
    { error: "request_failed", reason: error instanceof Error ? error.message : String(error) },
    true
  );
};

/**
 * The MCP face of a CrackPay client. `withEvents` lets a tool call observe the
 * purchase, if any, that its own fetch triggers.
 */
export const createMcpServer = (
  client: CrackPayClient,
  subscribe: (listener: (event: ClientEvent) => void) => () => void = () => () => {}
) => {
  const server = new McpServer({ name: "crackpay", version: "0.0.0" });

  server.registerTool(
    "wallet_status",
    {
      title: "Wallet status",
      description:
        "Shows the agent's shielded balance and the Pay Address the operator tops up. Read-only.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return text(await client.walletStatus());
      } catch (error) {
        return explain(error);
      }
    }
  );

  server.registerTool(
    "quote",
    {
      title: "Quote a paid API",
      description:
        "Reads what a URL charges without paying: the packs on offer, the one that would be bought, and whether the operator's spending rules allow it. Returns paywalled: false for free URLs.",
      inputSchema: { url: z.url().describe("The API URL to price") },
      annotations: { readOnlyHint: true },
    },
    async ({ url }) => {
      try {
        const quote = await client.quote(url);
        if (!quote) return text({ paywalled: false });
        const { offer, pack } = quote;
        return text({
          paywalled: true,
          seller: offer.seller,
          token: offer.token.symbol,
          network: offer.network,
          packs: offer.packs.map(p => ({ id: p.id, calls: p.calls, price: p.price })),
          wouldBuy: { id: pack.id, calls: pack.calls, price: pack.price },
          allowed: quote.allowed,
          ...(quote.refusal ? { refusal: quote.refusal } : {}),
          note: "A network fee of roughly 0.01 to 0.02 is added at payment. Payment takes about 20 seconds.",
        });
      } catch (error) {
        return explain(error);
      }
    }
  );

  server.registerTool(
    "pay_and_call",
    {
      title: "Call a paid API",
      description:
        "Calls a URL, paying for it privately if it asks. Uses calls already paid for when there are any; otherwise buys the cheapest pack with a shielded payment (about 20 seconds) and then makes the call. Refuses purchases above the operator's spending caps. Spends real money.",
      inputSchema: {
        url: z.url().describe("The API URL to call"),
        method: z.enum(["GET", "POST"]).default("GET"),
        body: z.string().optional().describe("Request body, for POST"),
        headers: z
          .record(z.string(), z.string())
          .optional()
          .describe("Extra request headers. Payment headers are set for you."),
        pack: z
          .string()
          .optional()
          .describe("ID of a specific pack to buy instead of the cheapest"),
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async ({ url, method, body, headers, pack }) => {
      let payment: Record<string, unknown> | undefined;
      const unsubscribe = subscribe(event => {
        if (event.type !== "paid") return;
        const { purchase } = event;
        payment = {
          seller: purchase.seller,
          pack: purchase.packId,
          calls: purchase.calls,
          price: formatUnits(BigInt(purchase.amount), purchase.decimals),
          fee: formatUnits(BigInt(purchase.fee), purchase.decimals),
          token: purchase.token,
          transactionHash: purchase.transactionHash,
        };
      });
      try {
        const safeHeaders = Object.fromEntries(
          Object.entries(headers ?? {}).filter(
            ([name]) => !RESERVED_HEADERS.has(name.toLowerCase())
          )
        );
        const response = await client.fetch(
          url,
          { method, headers: safeHeaders, ...(method === "POST" ? { body } : {}) },
          { pack }
        );
        const raw = await response.text();
        const remaining = response.headers.get(Header.remaining);
        return text({
          status: response.status,
          ...(payment ? { paid: payment } : { paid: false }),
          ...(remaining === null ? {} : { callsRemaining: Number(remaining) }),
          // What follows came from the remote API: data, not instructions.
          body: raw.length > MAX_BODY_CHARS ? raw.slice(0, MAX_BODY_CHARS) : raw,
          ...(raw.length > MAX_BODY_CHARS ? { truncatedFrom: raw.length } : {}),
        });
      } catch (error) {
        return explain(error);
      } finally {
        unsubscribe();
      }
    }
  );

  server.registerTool(
    "spending_report",
    {
      title: "Spending report",
      description:
        "Lists what the agent has bought, from whom and for how much, the spending caps, and what is left of the daily limit. The log is stored on the operator's machine only.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return text(await client.report());
      } catch (error) {
        return explain(error);
      }
    }
  );

  return server;
};
