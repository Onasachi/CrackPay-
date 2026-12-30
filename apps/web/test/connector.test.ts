import assert from "node:assert/strict";
import { test } from "node:test";
import { createConnector, type ConnectorOptions } from "../src/connector.ts";

const offer = {
  scheme: "anoma-shielded-prepaid",
  seller: "CrackPay demo",
  network: "bsc",
  token: { symbol: "USDT", address: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 },
  payTo: "PAYADDRESS",
  sessionId: "session-1",
  expiresAt: "2027-01-01T00:10:00.000Z",
  packs: [{ id: "starter", calls: 25, amount: "250000000000000000", price: "0.25" }],
  resource: "/v1/price/BNB",
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Calls one tool over HTTP, as a chat app would, and returns what the tool said. */
const callTool = async (options: ConnectorOptions, name: string, args: Record<string, unknown>) => {
  const response = await createConnector(options).handle(
    new Request("https://crackpay.xyz/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
  );
  assert.equal(response.status, 200);
  const { result } = (await response.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  return { isError: result.isError === true, data: JSON.parse(result.content[0]!.text) };
};

const seller = (handler: (url: string, headers: Headers) => Response) => {
  const seen: { url: string; headers: Headers; redirect?: string }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: String(input), headers, redirect: init?.redirect });
    return handler(String(input), headers);
  }) as typeof globalThis.fetch;
  return { fetch, seen };
};

test("the server lists its two tools without a session", async () => {
  const response = await createConnector().handle(
    new Request("https://crackpay.xyz/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
  );
  const { result } = (await response.json()) as { result: { tools: { name: string }[] } };
  assert.deepEqual(result.tools.map(tool => tool.name).sort(), ["call", "quote"]);
});

test("a quote returns the offer and a pay link that leaves the session ID out", async () => {
  const { fetch, seen } = seller(() => json(402, { crackpay: 1, error: "payment_required", message: "", offer }));
  const { data, isError } = await callTool({ fetch }, "quote", { url: "https://crackpay.xyz/v1/price/BNB" });

  assert.equal(isError, false);
  assert.equal(data.sessionId, "session-1");
  assert.equal(data.payTo, "PAYADDRESS");
  const link = new URL(data.packs[0].payPage);
  assert.equal(link.origin + link.pathname, "https://crackpay.xyz/pay.html");
  assert.equal(link.search, "", "nothing about the offer is sent to the server");
  const shown = new URLSearchParams(link.hash.slice(1));
  assert.equal(shown.get("to"), "PAYADDRESS");
  assert.equal(shown.get("amount"), "0.25");
  assert.ok(!link.href.includes("session-1"), "the session ID claims the pack, so it stays out of links");
  assert.equal(seen[0]!.redirect, "manual");
});

test("the first call after paying presents the session, later calls the token", async () => {
  const { fetch, seen } = seller((_url, headers) =>
    headers.get("x-crackpay-session") === "session-1"
      ? json(200, { price: 1 }, { "x-crackpay-token": "tok", "x-crackpay-calls-remaining": "24" })
      : json(200, { price: 2 }, { "x-crackpay-calls-remaining": "23" })
  );
  const url = "https://crackpay.xyz/v1/price/BNB";
  const first = await callTool({ fetch }, "call", { url, sessionId: "session-1" });
  assert.equal(first.data.token, "tok");
  assert.equal(first.data.callsRemaining, 24);
  assert.deepEqual(JSON.parse(first.data.body), { price: 1 });

  const second = await callTool({ fetch }, "call", { url, token: "tok" });
  assert.equal(second.data.callsRemaining, 23);
  assert.equal(seen[1]!.headers.get("authorization"), "CrackPay tok");
  assert.equal(seen[1]!.headers.get("x-crackpay-session"), null);
});

test("an unpaid session is reported as pending, not as a failure", async () => {
  const { fetch } = seller(() => json(402, { crackpay: 1, error: "payment_pending", message: "", offer }));
  const { data, isError } = await callTool({ fetch }, "call", { url: "https://crackpay.xyz/v1/price/BNB", sessionId: "session-1" });
  assert.equal(isError, false);
  assert.equal(data.status, "payment_pending");
});

test("a used-up pack comes back with a new offer to pay", async () => {
  const { fetch } = seller(() => json(402, { crackpay: 1, error: "pack_exhausted", message: "", offer: { ...offer, sessionId: "session-2" } }));
  const { data } = await callTool({ fetch }, "call", { url: "https://crackpay.xyz/v1/price/BNB", token: "tok" });
  assert.equal(data.status, "pack_exhausted");
  assert.equal(data.newOffer.sessionId, "session-2");
});

test("only listed sellers are called, over https, without credentials in the URL", async () => {
  const { fetch, seen } = seller(() => json(200, {}));
  for (const url of [
    "https://evil.example/v1/price/BNB",
    "http://crackpay.xyz/v1/price/BNB",
    "https://user:pass@crackpay.xyz/v1/price/BNB",
    "https://crackpay.xyz.evil.example/x",
    "http://crackpay-api:8402/seller",
    "http://169.254.169.254/latest/meta-data",
    "file:///etc/passwd",
    "not a url",
  ]) {
    for (const [tool, args] of [["quote", { url }], ["call", { url, sessionId: "s" }]] as const) {
      const { data, isError } = await callTool({ fetch }, tool, args);
      assert.equal(isError, true, url);
      assert.equal(data.error, "refused", url);
    }
  }
  assert.equal(seen.length, 0, "nothing was fetched");
});

test("a seller on the same private network is reached by its inside address", async () => {
  const { fetch, seen } = seller(() => json(402, { crackpay: 1, error: "payment_required", message: "", offer }));
  await callTool(
    { fetch, upstreams: { "crackpay.xyz": "http://crackpay-api:8402" } },
    "quote",
    { url: "https://crackpay.xyz/v1/price/BNB?x=1" }
  );
  assert.equal(seen[0]!.url, "http://crackpay-api:8402/v1/price/BNB?x=1");
});

test("a seller that cannot be reached is reported plainly", async () => {
  const fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof globalThis.fetch;
  const { data, isError } = await callTool({ fetch }, "quote", { url: "https://crackpay.xyz/v1/price/BNB" });
  assert.equal(isError, true);
  assert.equal(data.error, "seller_unreachable");
});
