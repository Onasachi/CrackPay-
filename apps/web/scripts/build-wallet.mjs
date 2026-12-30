// Bundles the browser wallet (wallet/main.ts) to public/wallet/, with the SDK's WebAssembly beside it.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public/wallet");
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, "wallet/main.ts")],
  outfile: join(out, "wallet.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
  // The package's own entry reads seed files from disk; the browser gets the parts that do not.
  alias: { "@crackpay/core": join(root, "wallet/core-browser.ts") },
  logLevel: "warning",
});

// The bindings look for their binary two folders above themselves. In the bundle it sits beside it.
const bundle = join(out, "wallet.js");
const code = readFileSync(bundle, "utf8");
const original = "../../generated/web/wasm-bindgen/index_bg.wasm";
if (code.split(original).length !== 2) throw new Error("The bindings no longer reference their binary as expected");
writeFileSync(bundle, code.replace(original, "./index_bg.wasm"));

const require = createRequire(join(root, "../../packages/core/package.json"));
const sdk = createRequire(require.resolve("@anomaorg/anoma-app-sdk"));
const bindings = dirname(sdk.resolve("@anomaorg/arm-bindings/package.json"));
copyFileSync(join(bindings, "generated/web/wasm-bindgen/index_bg.wasm"), join(out, "index_bg.wasm"));
console.log(`wallet bundle: ${(code.length / 1024).toFixed(0)} kB`);
