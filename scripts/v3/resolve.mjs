// Lets Node's test runner load the app's TypeScript as Vite does: extensionless relative imports,
// Vite's aliases (vite.config.mjs) and CSS or `?raw` imports (empty). Import it first, then load the
// app's modules with `await import(…)`: static imports are resolved before this file runs.
import * as NodeFS from "node:fs";
import { registerHooks } from "node:module";
import * as NodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const src = NodePath.resolve(import.meta.dirname, "../../src");
const ALIAS = {
  "@t3tools/contracts": "t3/contracts.ts",
  "effect/DateTime": "t3/dateTime.ts",
};
const EMPTY = "data:text/javascript,export default ''";

const withExtension = (url) => {
  const file = fileURLToPath(url);
  if (/\.[mc]?[jt]sx?$/.test(file) && NodeFS.existsSync(file)) return url;
  for (const ext of [".ts", ".tsx", "/index.ts"]) if (NodeFS.existsSync(file + ext)) return pathToFileURL(file + ext).href;
  return null;
};

registerHooks({
  resolve(specifier, context, next) {
    if (/\.css$|\?raw$/.test(specifier)) return { url: EMPTY, shortCircuit: true };
    if (ALIAS[specifier]) return { url: pathToFileURL(NodePath.join(src, ALIAS[specifier])).href, shortCircuit: true };
    const parent = context.parentURL;
    let url = null;
    if (specifier.startsWith("~/")) url = pathToFileURL(NodePath.join(src, specifier.slice(2))).href;
    else if (specifier.startsWith(".") && parent?.startsWith("file:")) url = new URL(specifier, parent).href;
    if (url !== null) {
      const found = withExtension(url);
      if (found !== null) return { url: found, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
