/**
 * The CrackPay website: the landing page, the docs under /docs/, and the hosted connector at /mcp.
 * It holds no wallet and no keys.
 *
 * The docs are a Docusaurus site in apps/docs. Build them first with `pnpm docs:build`; without a
 * build, /docs/ answers 404.
 *
 *   PORT       default 8400
 *   DOCS_DIR   default ../../docs/build
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { connectorOptionsFromEnv, createConnector } from "./connector.ts";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "../public");
const docsDir = resolve(here, process.env.DOCS_DIR ?? "../../docs/build");

const app = new Hono();
app.get("/healthz", c => c.text("ok"));
// The hosted connector. It holds no keys either: see connector.ts.
const connector = createConnector(connectorOptionsFromEnv());
app.all("/mcp", c => connector.handle(c.req.raw));

/**
 * The pay page handles a wallet key, so it gets the strictest rules a browser will enforce: scripts
 * only from this site, network calls only to this site and AnomaPay's two services, and no other
 * site may frame it (a framed pay button could be clicked without the user seeing it).
 */
const WALLET_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self' https://pay.v2.prod.heliax.app https://galileo.v2.prod.heliax.app",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
/** The listing page handles an owner's API key and manage token: this site's scripts and this site's API only. */
const LISTING_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
app.use("*", async (c, next) => {
  await next();
  const path = c.req.path;
  if (path === "/apis.html" || path === "/apis" || path === "/apis.js" || path === "/list.html") {
    c.header("Content-Security-Policy", LISTING_CSP);
    c.header("X-Frame-Options", "DENY");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-cache");
    return;
  }
  if (path !== "/pay.html" && path !== "/pay" && !path.startsWith("/wallet/")) return;
  c.header("Content-Security-Policy", WALLET_CSP);
  c.header("X-Frame-Options", "DENY");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  // A stale copy of the wallet's code must not outlive an update.
  c.header("Cache-Control", "no-cache");
});
app.get("/pay", c => c.redirect("/pay.html", 302));
app.get("/apis", c => c.redirect("/apis.html", 302));
app.get("/list.html", c => c.redirect("/apis.html#list", 302));

// On a server the proxy sends /v1 to the API. On a developer's machine there is no proxy, so
// with API_UPSTREAM set this server passes /v1 along itself, for the pages that call it.
if (process.env.API_UPSTREAM) {
  const upstream = process.env.API_UPSTREAM.replace(/\/$/, "");
  app.all("/v1/*", async c => {
    const url = new URL(c.req.url);
    const hasBody = c.req.method !== "GET" && c.req.method !== "HEAD";
    const answer = await fetch(upstream + url.pathname + url.search, {
      method: c.req.method,
      headers: Object.fromEntries(
        ["content-type", "authorization", "accept", "x-crackpay-session"].flatMap(name => {
          const value = c.req.header(name);
          return value ? [[name, value]] : [];
        })
      ),
      body: hasBody ? await c.req.text() : undefined,
      redirect: "manual",
    });
    return new Response(answer.body, { status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "application/json" } });
  });
}

app.get("/docs", c => c.redirect("/docs/", 301));
app.get("/docs.html", c => c.redirect("/docs/", 301));

app.use(
  "/docs/*",
  serveStatic({
    root: docsDir,
    rewriteRequestPath: path => {
      const inner = path.slice("/docs".length);
      return inner.endsWith("/") ? inner + "index.html" : inner;
    },
  })
);
app.get("/docs/*", c => c.html(notFound, 404));

app.use(
  "/*",
  serveStatic({
    root: publicDir,
    rewriteRequestPath: path => (path === "/" ? "/index.html" : path),
  })
);

const notFound = `<!doctype html><meta charset="utf-8"><title>Not found · CrackPay</title><link rel="stylesheet" href="/styles.css"><div class="wrap" style="padding:80px 24px"><h1>Page not found</h1><p><a href="/docs/">Back to the docs</a></p></div>`;

const port = Number(process.env.PORT ?? 8400);
serve({ fetch: app.fetch, port }, () => console.log(`web on http://localhost:${port}`));
