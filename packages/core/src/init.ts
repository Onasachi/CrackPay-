import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { initSdk } from "@anomaorg/anoma-app-sdk";

let ready: Promise<void> | undefined;

/**
 * Loads the SDK's WebAssembly module. Call once before any keyring or resource
 * work; repeat calls share the first one, and a failed load is tried again on the next call.
 *
 * arm-bindings 2.0.0 loads its binary with `fetch(new URL(..., import.meta.url))`,
 * which Node's fetch rejects for file: URLs. While the SDK initialises, fetch is
 * wrapped to serve file: URLs from disk; every other request passes through.
 */
export const initAnoma = (): Promise<void> =>
  (ready ??= init().catch(error => {
    // A failed load must not be remembered, or one bad start would fail every later call.
    ready = undefined;
    throw error;
  }));

const init = async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const url =
      input instanceof URL
        ? input
        : typeof input === "string" && input.startsWith("file:")
          ? new URL(input)
          : undefined;
    if (url?.protocol !== "file:") return originalFetch(input, options);
    return new Response(await readFile(fileURLToPath(url)), {
      headers: { "Content-Type": "application/wasm" },
    });
  };
  try {
    await initSdk();
  } finally {
    globalThis.fetch = originalFetch;
  }
};
