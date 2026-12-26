/**
 * The CrackPay website: landing page and docs. Static pages only: it holds no
 * wallet and no keys, so the pages can be served from anywhere.
 *
 *   PORT   default 8400
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

const app = new Hono();
app.get("/healthz", c => c.text("ok"));
app.get("/docs", c => c.redirect("/docs.html"));

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "../public");
app.use(
  "/*",
  serveStatic({
    root: publicDir,
    rewriteRequestPath: path => (path === "/" ? "/index.html" : path),
  })
);

const port = Number(process.env.PORT ?? 8400);
serve({ fetch: app.fetch, port }, () => console.log(`web on http://localhost:${port}`));
