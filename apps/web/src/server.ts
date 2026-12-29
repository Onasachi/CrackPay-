/**
 * The CrackPay website: the landing page, and the docs under /docs/. Static files only: it holds
 * no wallet and no keys, so the pages can be served from anywhere.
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

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "../public");
const docsDir = resolve(here, process.env.DOCS_DIR ?? "../../docs/build");

const app = new Hono();
app.get("/healthz", c => c.text("ok"));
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
