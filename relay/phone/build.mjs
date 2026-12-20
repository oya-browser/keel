// Builds the phone page into `relay/public/`, which the Worker serves at `/pair`.
//
// Hashed file names so the script and styles can be cached for good while the page itself is
// never cached, and a size budget: this is loaded over a phone's connection, on the way to
// approving something that is waiting.
import { build } from "esbuild";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
/** `--app`: the build the phone app bundles (`mobile/dist`, opened as `index.html`), rather than
 *  the one the relay and the gateway serve at `/pair`. Same source, same budget. */
const app = process.argv.includes("--app");
const out = app ? join(here, "..", "..", "mobile", "dist") : join(here, "..", "public");
/** The most the script and styles needed to open the page may weigh, gzipped. */
const BUDGET = 60 * 1024;
/** The most everything loaded later may weigh: the terminal view, fetched the first time its
 *  tab is opened, so it is never on the way to approving something. */
const LATER_BUDGET = 160 * 1024;
/** What of the desktop app this page is built from, and nothing else of it. */
const SHARED = [/^\.\.\/desktop\/src\/chat-(?:constants|follow)\.ts$/, /^\.\.\/desktop\/src\/(?:reduce|tool-runs|mcp-display|edit-lines|edit-preview)\.ts$/, /^\.\.\/desktop\/src\/delivery\/model\.ts$/, /^\.\.\/desktop\/src\/voice\/dictation\.ts$/, /^\.\.\/desktop\/src\/design\/tokens\.css$/, /^\.\.\/desktop\/src\/fonts\/[^/]+\.woff2$/];

// The relay's `public/app/` is the app's signed page (`publish-app.mjs`), and wrangler runs this
// before every deploy: only what this writes is cleared.
rmSync(app ? out : join(out, "assets"), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const entries = { app: app ? "phone/src/app.tsx" : "phone/src/main.tsx", style: "phone/src/app.css" };
const result = await build({
  absWorkingDir: join(here, ".."),
  entryPoints: entries,
  bundle: true,
  // A tab opened later is its own file: a dynamic `import()` is a chunk, not launch weight.
  splitting: true,
  chunkNames: "[name]-[hash]",
  minify: true,
  format: "esm",
  target: ["es2022", "safari16", "chrome110"],
  jsx: "automatic",
  jsxImportSource: "preact",
  loader: { ".woff2": "file" },
  outdir: join(out, "assets"),
  entryNames: "[name]-[hash]",
  assetNames: "[name]-[hash]",
  metafile: true,
  logLevel: "warning",
});

const outputs = Object.keys(result.metafile.outputs);
/** Dynamic imports also have entry points. Only the requested entry can boot the phone page. */
const entry = (suffix) => {
  const source = suffix === ".js" ? entries.app : entries.style;
  const file = outputs.find((path) => path.endsWith(suffix) && result.metafile.outputs[path].entryPoint === source);
  if (!file) throw new Error(`No phone bundle for ${source}`);
  return file;
};
const named = (suffix) => "/" + relative(out, join(here, "..", entry(suffix))).replaceAll("\\", "/");
/** A file and everything it imports statically: what must arrive before the page runs. */
function atLaunch(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const imported of result.metafile.outputs[file].imports) if (imported.kind === "import-statement") atLaunch(imported.path, seen);
  return seen;
}
// A failed import can poison its URL in the module registry. Keep only the names of
// retriable Chat assets in the page, without downloading their code at launch.
const chatAssets = ["chat-views", "suggestions", "next-message"].map((name) => {
  const file = outputs.find((f) => result.metafile.outputs[f].entryPoint?.match(new RegExp(`^phone/src/${name}\\.tsx?$`)));
  if (!file) throw new Error("Missing Chat chunk " + name);
  const initial = atLaunch(entry(".js"));
  if ([...atLaunch(file)].some((dep) => dep !== file && !initial.has(dep)))
    throw new Error("Retry needs a single deferred asset for " + name);
  return `<meta name="${name}" content="${basename(file)}">`;
}).join("\n");
// The app is an app: a tap is never a zoom, as in any native one. The web page keeps pinch-zoom,
// which a browser reader may need and expects.
const viewport = app ? "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" : "width=device-width, initial-scale=1, viewport-fit=cover";
const page = readFileSync(join(here, "pair.html"), "utf8").replace("</head>", chatAssets + "\n</head>").replace("__JS__", named(".js")).replace("__CSS__", named(".css")).replace(/(<meta name="viewport" content=")[^"]*/, `$1${viewport}`);
writeFileSync(join(out, app ? "index.html" : "pair.html"), page);
// How new the app's own copy is: a signed page from the relay replaces it only if newer
// (`publish-app.mjs`, `mobile/src-tauri/src/page.rs`).
if (app) writeFileSync(join(out, "manifest.json"), JSON.stringify({ seq: Date.now() }));

const strays = Object.keys(result.metafile.inputs).filter((input) => input.startsWith("../") && !SHARED.some((allowed) => allowed.test(input)));
if (strays.length) throw new Error(`The phone page may not be built from: ${strays.join(", ")}`);
// The browser page runs where there is no app around it: a native import builds and then fails.
const native = app ? [] : Object.keys(result.metafile.inputs).filter((input) => input.includes("@tauri-apps"));
if (native.length) throw new Error(`The browser page may not import the app's native code: ${native.join(", ")}`);
const gzipped = (files) => files.reduce((sum, file) => sum + gzipSync(readFileSync(join(here, "..", file))).length, 0);
const first = [...atLaunch(entry(".js")), entry(".css")];
const later = outputs.filter((file) => /\.(js|css)$/.test(file) && !first.includes(file));
const weight = gzipped(first);
if (weight > BUDGET) throw new Error(`The phone page is ${weight} bytes gzipped; its budget is ${BUDGET}.`);
if (gzipped(later) > LATER_BUDGET) throw new Error(`What the phone page loads later is ${gzipped(later)} bytes gzipped; its budget is ${LATER_BUDGET}.`);
console.log(`phone page: ${(weight / 1024).toFixed(1)} KB gzipped of ${BUDGET / 1024}, and ${(gzipped(later) / 1024).toFixed(1)} KB later of ${LATER_BUDGET / 1024}`);
