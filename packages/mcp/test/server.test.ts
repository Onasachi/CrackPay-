import assert from "node:assert/strict";
import { test } from "node:test";
import { SpendingRefusedError, type ClientEvent, type CrackPayClient } from "@crackpay/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.ts";

const connect = async (stub: Partial<CrackPayClient>, emit?: { fire?: (e: ClientEvent) => void }) => {
  const listeners = new Set<(e: ClientEvent) => void>();
  if (emit) emit.fire = e => listeners.forEach(l => l(e));
  const server = createMcpServer(stub as CrackPayClient, l => {
    listeners.add(l);
    return () => listeners.delete(l);
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text: string }[];
    return { isError: result.isError === true, data: JSON.parse(content[0]!.text) };
  };
  return { client, call };
};

test("exposes the four tools", async () => {
  const { client } = await connect({});
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ["pay_and_call", "quote", "spending_report", "wallet_status"]);
});

test("pay_and_call returns the body, the payment and the calls left", async () => {
  const emit: { fire?: (e: ClientEvent) => void } = {};
  let seen: { url: string; init?: RequestInit } | undefined;
  const { call } = await connect(
    {
      fetch: async (url, init) => {
        seen = { url: String(url), init };
        emit.fire!({
          type: "paid",
          purchase: { seller: "s", packId: "small", calls: 2, amount: "50000000000000000", fee: "14000000000000000", decimals: 18, token: "USDT", transactionHash: "0xabc" } as never,
        });
        return new Response('{"price":1}', { headers: { "x-crackpay-calls-remaining": "1" } });
      },
    },
    emit
  );
  const { isError, data } = await call("pay_and_call", {
    url: "http://seller.test/v1/price/BNB",
    headers: { Authorization: "Bearer stolen", "X-CrackPay-Session": "x", Accept: "application/json" },
  });
  assert.equal(isError, false);
  assert.equal(data.status, 200);
  assert.equal(data.body, '{"price":1}');
  assert.equal(data.callsRemaining, 1);
  assert.equal(data.paid.pack, "small");
  assert.equal(data.paid.price, "0.05");
  assert.equal(data.paid.fee, "0.014");
  assert.deepEqual(seen?.init?.headers, { Accept: "application/json" }, "payment headers cannot be set by the agent");
});

test("a spending refusal comes back as an error the agent cannot argue with", async () => {
  const { call } = await connect({
    fetch: async () => {
      throw new SpendingRefusedError("daily_limit_reached", "over the 1 daily limit");
    },
  });
  const { isError, data } = await call("pay_and_call", { url: "http://seller.test/x" });
  assert.equal(isError, true);
  assert.equal(data.refused, "daily_limit_reached");
  assert.match(data.note, /Nothing was paid/);
});

test("quote reports free URLs and refusals", async () => {
  const free = await connect({ quote: async () => undefined });
  assert.deepEqual((await free.call("quote", { url: "http://seller.test/free" })).data, { paywalled: false });
  const bad = await connect({});
  const refusedInput = await bad.client.callTool({ name: "quote", arguments: { url: "not a url" } });
  assert.equal(refusedInput.isError, true);
});
