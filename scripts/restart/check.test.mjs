// What a restarted server gives a page that was open before (vite/catchUp.mjs), without a browser:
// the cards that changed meanwhile as Vite's own updates, and from then on updates for later edits.
// The page's side is scripts/restart/restart.browser.mjs.
// Run: node --test scripts/restart/check.test.mjs
import assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { test } from "node:test";

import { createServer } from "vite";

import { boundariesOf, catchUpPlugin } from "../../vite/catchUp.mjs";
import { devVersionPlugin } from "../../vite/devVersion.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");

/** A server just started, that has served nothing yet, over a cards folder of its own. */
async function restarted(t, files) {
  const dir = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-catch-up-")));
  for (const [name, text] of Object.entries(files)) NodeFS.writeFileSync(NodePath.join(dir, name), text);
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    cacheDir: NodePath.join(dir, ".vite"),
    optimizeDeps: { noDiscovery: true },
    plugins: [devVersionPlugin(), catchUpPlugin({ dir })],
    server: { host: "127.0.0.1", port: 0, ws: false, hmr: false, watch: { ignored: () => true }, fs: { allow: [root, dir] } },
  });
  await server.listen();
  t.after(async () => {
    await server.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const ask = (body) =>
    fetch(`${url}/__lalala/catch-up`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
  return { dir, server, ask, url, at: (name) => `/@fs${dir}/${name}` };
}
const HOT = "import.meta.hot.accept();\n";

test("a card changed while the page was cut off comes as an update, an untouched one doesn't", async (t) => {
  const page = await restarted(t, {
    "index.js": `import data from "./data.json";\nexport default data;\n${HOT}`,
    "Board.js": `export const board = 1;\n${HOT}`,
    "data.json": `{"n":1}`,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const since = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 30));
  NodeFS.writeFileSync(NodePath.join(page.dir, "data.json"), `{"n":2}`);
  const paths = [page.at("index.js"), page.at("Board.js")];
  const { updates, reload } = await page.ask({ paths, since });
  assert.equal(reload, false);
  // The data has no update of its own: the card that imports it takes it.
  assert.deepEqual(updates.map((update) => update.path), [page.at("index.js")]);
  const code = await fetch(`${page.url}${updates[0].acceptedPath}?t=${updates[0].timestamp}`).then((r) => r.text());
  assert.match(code, /data\.json\?.*t=\d+/, "the new card asks for the new data, not the browser's old copy");
});

test("once it asked, Vite knows the page's cards and tells about later edits", async (t) => {
  const page = await restarted(t, { "Board.js": `export const board = 1;\n${HOT}` });
  const graph = page.server.environments.client.moduleGraph;
  const file = NodePath.join(page.dir, "Board.js");
  assert.equal(graph.getModulesByFile(file), undefined, "a restarted server knows no card");
  await page.ask({ paths: [page.at("Board.js")], since: Date.now() + 1000 });
  assert.equal([...(graph.getModulesByFile(file) ?? [])][0]?.isSelfAccepting, true);
});

test("`list` brings only the entry, whatever its age, and nothing outside the cards folder is read", async (t) => {
  const page = await restarted(t, { "index.js": `export default 1;\n${HOT}`, "Board.js": `export const board = 1;\n${HOT}` });
  const paths = [page.at("index.js"), page.at("Board.js"), "/src/main.tsx", "/@fs/etc/hosts"];
  const { updates } = await page.ask({ paths, since: 0, list: true });
  assert.deepEqual(updates.map((update) => update.path), [page.at("index.js")]);
  const all = await page.ask({ paths, since: 0 });
  assert.deepEqual(all.updates.map((update) => update.path).sort(), [page.at("Board.js"), page.at("index.js")]);
});

test("a broken or deleted card stays as the page has it, the others still come", async (t) => {
  const page = await restarted(t, { "Board.js": `export const board = 1;\n${HOT}`, "Broken.js": "export const = ;" });
  const { updates } = await page.ask({ paths: ["Board.js", "Broken.js", "Gone.js"].map(page.at), since: 0 });
  assert.ok(updates.some((update) => update.path === page.at("Board.js")));
  assert.ok(!updates.some((update) => update.path === page.at("Gone.js")));
});

test("the server tells its connect code, so a page from before the restart can connect", async (t) => {
  const page = await restarted(t, {});
  const version = await fetch(`${page.url}/__lalala/dev-version`).then((r) => r.json());
  assert.equal(version.token, page.server.config.webSocketToken);
  assert.ok(Math.abs(version.now - Date.now()) < 5000);
});

test("no module takes a change: only a reload does; one Vite hasn't read yet doesn't count", () => {
  const module = (url, isSelfAccepting, importers = []) => ({ url, isSelfAccepting, importers: new Set(importers), acceptedHmrDeps: new Set() });
  const card = module("/card", true);
  assert.deepEqual(boundariesOf(module("/data", false, [card])), [{ path: "/card", acceptedPath: "/card" }]);
  assert.equal(boundariesOf(module("/data", false)), null);
  assert.deepEqual(boundariesOf(module("/data", false, [card, module("/unread", undefined)])), [{ path: "/card", acceptedPath: "/card" }]);
  const taker = module("/taker", false);
  const dep = module("/dep", false, [taker]);
  taker.acceptedHmrDeps.add(dep);
  assert.deepEqual(boundariesOf(dep), [{ path: "/taker", acceptedPath: "/dep" }]);
});
